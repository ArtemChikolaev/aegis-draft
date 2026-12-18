// Package opendota fetches OpenDota raw data with cache, throttling and retries.
package opendota

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/aegis-draft/pipeline/internal/sourcehttp"
)

const BaseURL = "https://api.opendota.com/api/"

// DirectoryMaxAge — срок годности справочников /leagues, /teams, /heroes в raw-кэше. Они меняются
// со временем (новые лиги и герои, переименования и логотипы команд), а вечный кэш замораживал
// их на дате первой загрузки — новые турниры не попадали в discovery. Меньше суток, чтобы
// ежедневный крон освежал их и при сдвиге расписания GitHub; больше длительности прогона, чтобы
// повторные чтения внутри прогона шли из кэша.
const DirectoryMaxAge = 20 * time.Hour

type Config struct {
	APIKey        string
	CacheDir      string
	BaseURL       string
	MinInterval   time.Duration
	HTTPClient    *http.Client
	RequestBudget int
	// Now — часы для срока годности справочников (тесты); nil = time.Now.
	Now func() time.Time
}

type Client struct {
	apiKey    string
	transport *sourcehttp.Client
}

// ProMatch — строка discovery (/proMatches, /explorer): матч и его лига. Детали тянет FetchMatch.
type ProMatch struct {
	MatchID   int64 `json:"match_id"`
	StartTime int64 `json:"start_time"`
	LeagueID  int64 `json:"leagueid"`
}

type Match struct {
	MatchID       int64         `json:"match_id"`
	Duration      int           `json:"duration"`
	StartTime     int64         `json:"start_time"`
	LeagueID      int64         `json:"leagueid"`
	RadiantTeamID int64         `json:"radiant_team_id"`
	DireTeamID    int64         `json:"dire_team_id"`
	RadiantWin    bool          `json:"radiant_win"`
	Players       []MatchPlayer `json:"players"`
}

type MatchPlayer struct {
	AccountID   *int64 `json:"account_id"`
	Name        string `json:"name"`
	Personaname string `json:"personaname"`
	PlayerSlot  int    `json:"player_slot"`
	HeroID      int    `json:"hero_id"`
	LaneRole    int    `json:"lane_role"`
	IsRoaming   bool   `json:"is_roaming"`
	Kills       int    `json:"kills"`
	Deaths      int    `json:"deaths"`
	Assists     int    `json:"assists"`
	GoldPerMin  int    `json:"gold_per_min"`
	XPPerMin    int    `json:"xp_per_min"`
	LastHits    int    `json:"last_hits"`
	HeroDamage  int    `json:"hero_damage"`
}

// Team — запись из /teams (топ команд по рейтингу) и /teams/{id}.
type Team struct {
	TeamID  int64  `json:"team_id"`
	Name    string `json:"name"`
	Tag     string `json:"tag"`
	LogoURL string `json:"logo_url"`
}

// League — запись из /leagues. tier: premium|professional|amateur|excluded.
type League struct {
	LeagueID int64  `json:"leagueid"`
	Name     string `json:"name"`
	Tier     string `json:"tier"`
}

// Hero — запись из /heroes. Name — npc-идентификатор (npc_dota_hero_antimage),
// LocalizedName — отображаемое имя (Anti-Mage).
type Hero struct {
	ID            int    `json:"id"`
	Name          string `json:"name"`
	LocalizedName string `json:"localized_name"`
	// Только для первого импорта тегов. Новые форматы полей разбирает импортёр,
	// чтобы изменения необязательных метаданных не прерывали сбор матчей.
	PrimaryAttr json.RawMessage `json:"primary_attr,omitempty"`
	AttackType  json.RawMessage `json:"attack_type,omitempty"`
	Roles       json.RawMessage `json:"roles,omitempty"`
}

func New(cfg Config) (*Client, error) {
	baseURL := cfg.BaseURL
	if baseURL == "" {
		baseURL = BaseURL
	}
	interval := cfg.MinInterval
	if interval == 0 {
		// ~50 req/min: запас под Free Tier 60/min, чтобы не ловить 429 «minute rate limit».
		interval = 1200 * time.Millisecond
	}
	transport, err := sourcehttp.New(sourcehttp.Config{
		BaseURL: baseURL, CacheDir: filepath.Join(cfg.CacheDir, "opendota"),
		UserAgent:   "AegisDraft/0.2 (+https://github.com/aegis-draft)",
		MinInterval: interval, MaxAttempts: 4, Backoff: 500 * time.Millisecond,
		HTTPClient:    cfg.HTTPClient,
		RequestBudget: cfg.RequestBudget,
		Now:           cfg.Now,
	})
	if err != nil {
		return nil, err
	}
	return &Client{apiKey: cfg.APIKey, transport: transport}, nil
}

func (c *Client) Stats() sourcehttp.Stats { return c.transport.Stats() }

func (c *Client) FetchProMatches(ctx context.Context, lessThanMatchID int64) ([]ProMatch, error) {
	query := c.query()
	if lessThanMatchID > 0 {
		query.Set("less_than_match_id", strconv.FormatInt(lessThanMatchID, 10))
	}
	var matches []ProMatch
	if err := c.transport.GetJSON(ctx, "proMatches", query, nil, &matches); err != nil {
		return nil, fmt.Errorf("fetch pro matches: %w", err)
	}
	return matches, nil
}

// ExplorerMatchIDs — discovery матчей по league_id через /explorer (SQL на Postgres OpenDota).
// Один запрос отдаёт match_id/start_time/leagueid для НАБОРА лиг, заменяя пагинацию /proMatches
// (и достаёт старые лиги — TI/Major вне rolling-окна). sinceUnix>0 — нижняя граница окна
// (включительно), 0 — вся история; beforeUnix>0 — верхняя граница (исключительно, as-of сборки).
// Граница as-of входит в SQL, а значит и в ключ raw-кэша: новый as-of — новый запрос с актуальным
// списком матчей, повтор с тем же as-of — кэш. Возвращает строки discovery; детали тянет FetchMatch.
func (c *Client) ExplorerMatchIDs(ctx context.Context, leagueIDs []int64, sinceUnix, beforeUnix int64) ([]ProMatch, error) {
	if len(leagueIDs) == 0 {
		return nil, nil
	}
	ids := make([]string, len(leagueIDs))
	for i, id := range leagueIDs {
		ids[i] = strconv.FormatInt(id, 10)
	}
	sql := "SELECT match_id, start_time, leagueid FROM matches WHERE leagueid IN (" + strings.Join(ids, ",") + ")"
	if sinceUnix > 0 {
		sql += fmt.Sprintf(" AND start_time >= %d", sinceUnix)
	}
	if beforeUnix > 0 {
		sql += fmt.Sprintf(" AND start_time < %d", beforeUnix)
	}
	sql += " ORDER BY match_id DESC"
	query := c.query()
	query.Set("sql", sql)
	var resp struct {
		Rows []ProMatch `json:"rows"`
		Err  string     `json:"err"`
	}
	if err := c.transport.GetJSON(ctx, "explorer", query, nil, &resp); err != nil {
		return nil, fmt.Errorf("explorer match ids: %w", err)
	}
	if resp.Err != "" {
		return nil, fmt.Errorf("explorer sql error: %s", resp.Err)
	}
	return resp.Rows, nil
}

func (c *Client) FetchMatch(ctx context.Context, matchID int64) (*Match, error) {
	if matchID <= 0 {
		return nil, fmt.Errorf("invalid matchId %d", matchID)
	}
	var match Match
	if err := c.transport.GetJSON(ctx, fmt.Sprintf("matches/%d", matchID), c.query(), nil, &match); err != nil {
		return nil, fmt.Errorf("fetch match %d: %w", matchID, err)
	}
	return &match, nil
}

// FetchTeams возвращает /teams (топ ~1000 команд по рейтингу); кэш живёт DirectoryMaxAge.
func (c *Client) FetchTeams(ctx context.Context) ([]Team, error) {
	var teams []Team
	if err := c.transport.GetJSONMaxAge(ctx, "teams", c.query(), nil, DirectoryMaxAge, &teams); err != nil {
		return nil, fmt.Errorf("fetch teams: %w", err)
	}
	return teams, nil
}

// FetchTeam возвращает /teams/{id} — карточку одной команды.
//
// Зачем поштучно, если есть /teams: тот отдаёт топ по рейтингу страницами, и наши исторические
// составы в него не попадают — 5 страниц дали 62% покрытия логотипами и упёрлись в потолок.
// Поштучный запрос по проверке отдал логотип у 11 команд из 12 «непокрытых», то есть закрывает
// хвост целиком. Цена — по запросу на команду в паках (~320 ≈ 5 минут), и только в CI.
func (c *Client) FetchTeam(ctx context.Context, teamID int64) (*Team, error) {
	if teamID <= 0 {
		return nil, fmt.Errorf("invalid teamId %d", teamID)
	}
	var team Team
	path := fmt.Sprintf("teams/%d", teamID)
	if err := c.transport.GetJSON(ctx, path, c.query(), nil, &team); err != nil {
		return nil, fmt.Errorf("fetch team %d: %w", teamID, err)
	}
	return &team, nil
}

// FetchLeagues возвращает /leagues (все лиги с tier для классификации событий); кэш живёт
// DirectoryMaxAge — иначе новые турниры не попадают в discovery.
func (c *Client) FetchLeagues(ctx context.Context) ([]League, error) {
	var leagues []League
	if err := c.transport.GetJSONMaxAge(ctx, "leagues", c.query(), nil, DirectoryMaxAge, &leagues); err != nil {
		return nil, fmt.Errorf("fetch leagues: %w", err)
	}
	return leagues, nil
}

// FetchHeroes возвращает /heroes (справочник героев для heroes.json); кэш живёт DirectoryMaxAge.
func (c *Client) FetchHeroes(ctx context.Context) ([]Hero, error) {
	var heroes []Hero
	if err := c.transport.GetJSONMaxAge(ctx, "heroes", c.query(), nil, DirectoryMaxAge, &heroes); err != nil {
		return nil, fmt.Errorf("fetch heroes: %w", err)
	}
	return heroes, nil
}

func (c *Client) query() url.Values {
	query := make(url.Values)
	if c.apiKey != "" {
		query.Set("api_key", c.apiKey)
	}
	return query
}
