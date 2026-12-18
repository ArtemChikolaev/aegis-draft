// Package pipeline оркестрирует стадии ETL: fetch → normalize → aggregate → rate → emit → validate.
// Источник данных — OpenDota (--fetch-opendota); запуск без источника — ошибка, а не пустой датасет.
package pipeline

import (
	"context"
	"errors"
	"fmt"
	"log"
	"sort"
	"time"

	"github.com/aegis-draft/pipeline/internal/aggregate"
	"github.com/aegis-draft/pipeline/internal/artifact"
	"github.com/aegis-draft/pipeline/internal/collect"
	"github.com/aegis-draft/pipeline/internal/domain"
	"github.com/aegis-draft/pipeline/internal/emit"
	"github.com/aegis-draft/pipeline/internal/formats"
	"github.com/aegis-draft/pipeline/internal/model"
	"github.com/aegis-draft/pipeline/internal/normalize"
	"github.com/aegis-draft/pipeline/internal/opendota"
	"github.com/aegis-draft/pipeline/internal/rating"
	"github.com/aegis-draft/pipeline/internal/sourcehttp"
	"github.com/aegis-draft/pipeline/internal/tier1"
	"github.com/aegis-draft/pipeline/internal/validate"
)

type Config struct {
	Window              model.Format // формат окна (last_1y/last_2y/last_5y/valve_legacy)
	Out                 string       // куда писать JSON (web/public/data)
	CacheDir            string       // raw-кэш
	OpenDotaKey         string       // из env
	FetchOpenDota       bool         // источник OpenDota: raw-кэш + сеть в пределах бюджета; без него Run — ошибка
	MatchDetailLimit    int          // 0 = только /proMatches; >0 = details первых N матчей + normalize
	NormalizedOut       string       // промежуточный snapshot, не public game data
	AggregateOut        string       // player×hero, teammates, squad synergy; event mapping пока отдельно
	CollectWindow       bool         // пагинация полного окна + resumable details/career
	AsOf                string       // фиксированная UTC-дата YYYY-MM-DD для воспроизводимого окна
	MaxPages            int          // 0 = без ограничения; smoke/debug cap
	RequestBudget       int          // реальные HTTP attempts за запуск; cache hits бесплатны; 0 = unlimited
	NodeBinary          string
	SchemaValidator     string
	HeroMetaOut         string // необязательный снимок OpenDota /heroes для импорта тегов
	EmitDomain          bool   // собрать доменный датасет из OpenDota и записать в Out (S4)
	MinEventMatches     int    // порог матчей на событие (гасит мелкий tier-1 шум); 0 = без порога
	MaxMatchesPerLeague int    // потолок деталей на событие (Free Tier); 0 = без потолка
}

// errNothingToDo — запуск без источника данных. Прежний offline-режим эмитил в Out пустой
// «скелет» датасета, и голый `go run ./cmd/build` с дефолтным --out перезаписывал боевой
// web/public/data пустыми файлами.
var errNothingToDo = errors.New("nothing to do: no data source enabled (pass --fetch-opendota)")

// Run прогоняет пайплайн: OpenDota discovery → details → normalize → aggregate и, с EmitDomain,
// доменный датасет в Out. Raw-кэш переигрывается бесплатно, сеть расходует бюджет прогона.
func Run(ctx context.Context, cfg Config) error {
	if !cfg.FetchOpenDota {
		return errNothingToDo
	}
	if cfg.MatchDetailLimit < 0 {
		return fmt.Errorf("match-detail-limit must be non-negative")
	}
	if cfg.MaxPages < 0 || cfg.RequestBudget < 0 {
		return fmt.Errorf("max-pages and request-budget must be non-negative")
	}
	// discoveryBefore — полночь UTC дня as-of, верхняя граница explorer-дискавери (исключительно).
	// Она входит в SQL, а значит и в ключ raw-кэша: прогон с новым as-of заново спрашивает
	// discovery и видит свежие матчи и турниры, повтор с тем же as-of переигрывает кэш. Матчи
	// самого дня as-of приедут следующим прогоном — к тому времени OpenDota их распарсит.
	var discoveryBefore int64
	if cfg.EmitDomain {
		if cfg.MatchDetailLimit == 0 && !cfg.CollectWindow {
			return fmt.Errorf("emit-domain requires detail collection (--match-detail-limit or --collect-window)")
		}
		if cfg.AsOf == "" {
			return fmt.Errorf("emit-domain requires fixed --as-of YYYY-MM-DD for reproducible windows")
		}
		asOfDay, err := parseAsOf(cfg.AsOf)
		if err != nil {
			return err
		}
		discoveryBefore = asOfDay.Unix()
	}
	rcfg := rating.Default()

	if cfg.OpenDotaKey == "" {
		log.Printf("[fetch] OpenDota Free Tier без API key (лимит сервиса ниже premium)")
	}
	od, err := opendota.New(opendota.Config{APIKey: cfg.OpenDotaKey, CacheDir: cfg.CacheDir, RequestBudget: cfg.RequestBudget})
	if err != nil {
		return err
	}
	windowStart, asOf, err := collectionWindow(cfg)
	if err != nil {
		return err
	}
	maxPages := 1
	if cfg.CollectWindow {
		maxPages = cfg.MaxPages
	}
	// Tier-1 scope (PRD §5.4.1): доменный сбор оставляет только tier-1 лиги =
	// premium (из /leagues) ∪ курируемый реестр (OpenDota мислейблит EWC и др. как professional).
	var rollingLeagues, legacyLeagues []int64
	if cfg.EmitDomain {
		rollingLeagues, legacyLeagues, err = tier1LeagueSlices(ctx, od)
		if err != nil {
			return err
		}
		log.Printf("[fetch] tier-1 фильтр: %d rolling лиг + %d valve_legacy (TI/Major) лиг", len(rollingLeagues), len(legacyLeagues))
		// Прогреваем справочники teams/heroes ЗАРАНЕЕ (пока бюджет свежий), чтобы позже
		// emit-domain взял их из кэша даже если сбор деталей исчерпал бюджет прогона.
		if _, err := od.FetchTeams(ctx); err != nil {
			return domainFetchErr("teams", err)
		}
		if _, err := od.FetchHeroes(ctx); err != nil {
			return domainFetchErr("heroes", err)
		}
	}
	log.Printf("[fetch] OpenDota discovery (окно %s, as-of %s, budget %d)…", cfg.Window, asOf, cfg.RequestBudget)
	var collected *collect.OpenDotaResult
	if cfg.EmitDomain {
		// Discovery: все tier-1 лиги за всю историю (since=0) до as-of — pro career player×hero.
		// Оконные рейтинги/паки фильтруют матчи по windowStart в domain.Build; playerHeroStats
		// в aggregate — подмножество careerPlayerHeroStats (pro all-time vs pro window).
		collected, err = collect.OpenDotaExplorer(ctx, od, collect.ExplorerConfig{
			RollingLeagues: rollingLeagues, LegacyLeagues: legacyLeagues, WindowStartUnix: 0, BeforeUnix: discoveryBefore,
			CollectDetails: cfg.CollectWindow || cfg.MatchDetailLimit > 0, MaxMatchesPerLeague: cfg.MaxMatchesPerLeague,
			MatchLimit: cfg.MatchDetailLimit,
		})
	} else {
		// Raw/smoke без домена — прежняя пагинация proMatches (без league-фильтра).
		collected, err = collect.OpenDotaWindow(ctx, od, collect.OpenDotaConfig{
			WindowStartUnix: windowStart, MaxPages: maxPages, MatchLimit: cfg.MatchDetailLimit,
			CollectDetails: cfg.CollectWindow || cfg.MatchDetailLimit > 0, MaxMatchesPerLeague: cfg.MaxMatchesPerLeague,
		})
	}
	if err != nil {
		return err
	}
	log.Printf("[fetch] OpenDota: %d matches discovered, %d details, %d pages (raw cache: %s)",
		len(collected.ProMatches), len(collected.Details), collected.PagesRead, cfg.CacheDir)
	if cfg.CollectWindow && !collected.DiscoveryComplete && len(collected.Details) == 0 {
		stats := od.Stats()
		log.Printf("[progress] discovery=false; network=%d cache=%d stale=%d; artifacts preserved until details are available",
			stats.NetworkRequests, stats.CacheHits, stats.StaleCacheHits)
		return nil
	}
	if cfg.MatchDetailLimit > 0 || cfg.CollectWindow {
		if cfg.NormalizedOut == "" || cfg.AggregateOut == "" {
			return fmt.Errorf("normalized and aggregate output paths are required for detail collection")
		}
		snapshot, err := normalize.FromOpenDota(collected.Details)
		if err != nil {
			return fmt.Errorf("normalize OpenDota: %w", err)
		}
		aggregates, err := aggregate.FromOpenDota(snapshot, windowStart)
		if err != nil {
			return fmt.Errorf("aggregate OpenDota: %w", err)
		}
		// Chemistry считается ТОЛЬКО из наших нормализованных pro-матчей (aggregate.FromOpenDota:
		// пара = два игрока одной команды в одном матче). /players/{id}/peers отсюда убран
		// (v1.7.0): его with_games — пожизненный тотал по ВСЕМ матчам, включая пабы, а фильтр
		// «оба игрока — про» пабы не отсекает (два про в дуо-ранкеде оба про). Peers ещё и
		// затирали точный pro-счёт пары своим раздутым числом, из-за чего Yatoro+Save- получали
		// «81 совместную игру», никогда не играв вместе в про. Тот же вывод, что и по героям
		// (v1.5.0: pro window, career — только UI). Бонусом: минус ~1 запрос на пак-игрока.
		target := len(collected.ProMatches)
		if cfg.MatchDetailLimit > 0 && cfg.MatchDetailLimit < target {
			target = cfg.MatchDetailLimit
		}
		stats := od.Stats()
		status := &normalize.CollectionStatus{
			Window: string(cfg.Window), AsOf: asOf, WindowStart: windowStart,
			PagesRead: collected.PagesRead, DiscoveredMatches: len(collected.ProMatches), DiscoveryComplete: collected.DiscoveryComplete,
			DetailTargetMatches: target, DetailsComplete: collected.DetailsComplete,
			CareerComplete: cfg.CollectWindow && collected.DiscoveryComplete && collected.DetailsComplete,
			CacheHits:      stats.CacheHits, NetworkRequests: stats.NetworkRequests,
		}
		snapshot.Collection = status
		aggregates.Collection = status
		if err := aggregate.Validate(aggregates); err != nil {
			return fmt.Errorf("validate OpenDota aggregates: %w", err)
		}
		if err := normalize.WriteOpenDotaSnapshot(cfg.NormalizedOut, snapshot); err != nil {
			return fmt.Errorf("write normalized OpenDota snapshot: %w", err)
		}
		if err := artifact.WriteJSON(cfg.AggregateOut, aggregates); err != nil {
			return fmt.Errorf("write OpenDota aggregates: %w", err)
		}
		log.Printf("[progress] discovery=%t details=%d/%d (complete=%t) proCareer=%t; network=%d cache=%d stale=%d",
			collected.DiscoveryComplete, len(collected.Details), target, collected.DetailsComplete,
			status.CareerComplete, stats.NetworkRequests, stats.CacheHits, stats.StaleCacheHits)

		if cfg.EmitDomain {
			// Полное окно: emit, когда готовы discovery+details — из них считаются пакеты,
			// рейтинги, hero synergy и chemistry (всё выводится из наших pro-матчей, внешнего
			// обогащения на пару игроков больше нет). Пока details не готовы — прогрев кэша.
			if cfg.CollectWindow {
				if !status.DiscoveryComplete || !status.DetailsComplete {
					log.Printf("[progress] emit-domain отложен: discovery=%t details=%t; кэш прогрет, добор в след. прогоне",
						status.DiscoveryComplete, status.DetailsComplete)
					return nil
				}
			}
			if err := emitDomainDataset(ctx, od, cfg, snapshot, aggregates, rcfg); err != nil {
				if errors.Is(err, sourcehttp.ErrBudgetExhausted) {
					log.Printf("[progress] emit-domain отложен: бюджет исчерпан на справочниках; кэш прогрет, retry next run")
					return nil
				}
				return err
			}
			return nil
		}
	}
	log.Printf("[fetch] raw-only завершён; emit доменного датасета — флаг --emit-domain")
	return nil
}

// emitDomainDataset дотягивает teams/leagues/heroes, собирает доменный датасет из
// уже нормализованных матчей и агрегатов, валидирует инварианты и пишет в Out.
func emitDomainDataset(ctx context.Context, od *opendota.Client, cfg Config, snapshot *normalize.OpenDotaSnapshot, aggregates *aggregate.OpenDotaResult, rcfg rating.Config) error {
	asOf, err := parseAsOf(cfg.AsOf)
	if err != nil {
		return err
	}
	log.Printf("[domain] fetch teams/leagues/heroes…")
	teams, err := od.FetchTeams(ctx)
	if err != nil {
		return domainFetchErr("teams", err)
	}
	teams = enrichTeamLogos(ctx, od, teams, snapshot)
	leagues, err := od.FetchLeagues(ctx)
	if err != nil {
		return domainFetchErr("leagues", err)
	}
	heroes, err := od.FetchHeroes(ctx)
	if err != nil {
		return domainFetchErr("heroes", err)
	}
	windowStart, _, werr := collectionWindow(cfg)
	if werr != nil {
		return fmt.Errorf("emit-domain: %w", werr)
	}
	ds, err := domain.Build(domain.Input{
		Snapshot: snapshot, Aggregates: aggregates, Teams: teams, Leagues: leagues, Heroes: heroes,
		AsOf: asOf, Config: rcfg, RatingModelVersion: rating.ModelVersion, MinEventMatches: cfg.MinEventMatches,
		WindowStartUnix: windowStart,
	})
	if err != nil {
		return fmt.Errorf("build domain dataset: %w", err)
	}
	if err := validate.Dataset(ds); err != nil {
		return fmt.Errorf("validate domain dataset: %w", err)
	}
	log.Printf("[domain] events=%d packs=%d players=%d heroes=%d formats=%v → %s",
		len(ds.Events), len(ds.Packs), len(ds.Players), len(ds.Heroes), ds.Manifest.Formats, cfg.Out)
	if err := emit.WriteAll(cfg.Out, ds); err != nil {
		return fmt.Errorf("emit domain dataset: %w", err)
	}
	if cfg.HeroMetaOut != "" {
		if err := artifact.WriteJSON(cfg.HeroMetaOut, heroes); err != nil {
			return fmt.Errorf("write hero metadata: %w", err)
		}
	}
	if cfg.SchemaValidator != "" {
		log.Printf("[validate] JSON Schema → %s", cfg.Out)
		if err := validate.RunNode(ctx, cfg.NodeBinary, cfg.SchemaValidator, cfg.Out); err != nil {
			return err
		}
	}
	return nil
}

// tier1LeagueSlices — лиги для explorer-дискавери: rolling (все tier-1 по tier1.IsTier1 — premium
// ∪ professional-минус-шум; OpenDota мислейблит EWC/DreamLeague/OGA PIT как professional) + legacy
// (valve_legacy: все The International + курируемые Valve/DPC Major по tier1.IsValveLegacy — они вне
// rolling-окна и тянутся всей историей). Один /leagues-запрос (кэш живёт opendota.DirectoryMaxAge);
// id отсортированы для детерминизма и стабильных chunk-границ (кэш explorer).
func tier1LeagueSlices(ctx context.Context, od *opendota.Client) (rolling, legacy []int64, err error) {
	leagues, err := od.FetchLeagues(ctx)
	if err != nil {
		return nil, nil, domainFetchErr("leagues", err)
	}
	for _, league := range leagues {
		if tier1.IsTier1(league.Tier, league.Name) {
			rolling = append(rolling, league.LeagueID)
		}
		if tier1.IsValveLegacy(league.LeagueID, league.Name) {
			legacy = append(legacy, league.LeagueID)
		}
	}
	sort.Slice(rolling, func(i, j int) bool { return rolling[i] < rolling[j] })
	sort.Slice(legacy, func(i, j int) bool { return legacy[i] < legacy[j] })
	return rolling, legacy, nil
}

// domainFetchErr делает бюджетное исчерпание понятной ошибкой (нужны все три справочника).
func domainFetchErr(what string, err error) error {
	if errors.Is(err, sourcehttp.ErrBudgetExhausted) {
		// Оборачиваем через %w, чтобы вызывающий errors.Is увидел ErrBudgetExhausted
		// и отложил emit (а не падал фатально).
		return fmt.Errorf("emit-domain: budget exhausted fetching %s; cache warmed, retry next run: %w", what, err)
	}
	return fmt.Errorf("emit-domain fetch %s: %w", what, err)
}

func collectionWindow(cfg Config) (int64, string, error) {
	if !cfg.CollectWindow {
		return 1, "single-page", nil
	}
	if cfg.AsOf == "" {
		return 0, "", fmt.Errorf("collect-window requires fixed --as-of YYYY-MM-DD")
	}
	asOf, err := parseAsOf(cfg.AsOf)
	if err != nil {
		return 0, "", err
	}
	window, ok := formats.RollingWindow(cfg.Window)
	if !ok {
		return 0, "", fmt.Errorf("resumable time-window collection does not support %q", cfg.Window)
	}
	return window.Start(asOf).Unix(), cfg.AsOf, nil
}

// parseAsOf — дата сборки --as-of (YYYY-MM-DD) как UTC-полночь.
func parseAsOf(value string) (time.Time, error) {
	asOf, err := time.Parse("2006-01-02", value)
	if err != nil {
		return time.Time{}, fmt.Errorf("invalid as-of date %q: %w", value, err)
	}
	return asOf, nil
}

// enrichTeamLogos дотягивает логотипы команд, которых нет в топ-списке /teams.
//
// /teams отдаёт топ по рейтингу, и наши исторические составы туда не попадают: замер 2026-08-04
// дал 153 логотипа из 320 команд в паках (48%), а пять страниц пагинации — 62% и потолок.
// Поштучный /teams/{id} по выборке отдал логотип у 11 из 12 «непокрытых», то есть закрывает хвост.
//
// Отказ отдельного запроса НЕ роняет сборку: logoUrl необязателен по схеме, а UI держит фолбэк —
// падать из-за картинки нельзя. Запрашиваем только те команды, что реально встречаются в
// снапшоте, и только те, у кого логотипа ещё нет.
func enrichTeamLogos(ctx context.Context, od *opendota.Client, teams []opendota.Team, snapshot *normalize.OpenDotaSnapshot) []opendota.Team {
	known := make(map[int64]int, len(teams))
	for i, team := range teams {
		known[team.TeamID] = i
	}
	needed := make(map[int64]struct{})
	for _, match := range snapshot.Matches {
		for _, id := range []int{match.RadiantTeamID, match.DireTeamID} {
			teamID := int64(id)
			if teamID <= 0 {
				continue
			}
			if i, ok := known[teamID]; ok && teams[i].LogoURL != "" {
				continue
			}
			needed[teamID] = struct{}{}
		}
	}
	if len(needed) == 0 {
		return teams
	}
	log.Printf("[domain] дотягиваем логотипы: %d команд без logo_url", len(needed))
	// Порядок запросов фиксирован (map даёт случайный): под ограниченным бюджетом набор
	// команд, успевших получить логотип, обязан быть одним и тем же от прогона к прогону.
	ids := make([]int64, 0, len(needed))
	for teamID := range needed {
		ids = append(ids, teamID)
	}
	sort.Slice(ids, func(i, j int) bool { return ids[i] < ids[j] })
	filled, failed := 0, 0
	for _, teamID := range ids {
		team, err := od.FetchTeam(ctx, teamID)
		if err != nil && (ctx.Err() != nil || errors.Is(err, sourcehttp.ErrBudgetExhausted)) {
			// Отмена или конец бюджета: дальше крутить цикл бессмысленно, остаток доберёт следующий прогон.
			log.Printf("[domain] логотипы: остановлено (%v), не запрошено %d команд", err, len(ids)-filled-failed)
			break
		}
		if err != nil || team == nil || team.LogoURL == "" {
			failed++
			continue
		}
		if i, ok := known[teamID]; ok {
			teams[i].LogoURL = team.LogoURL
		} else {
			known[teamID] = len(teams)
			teams = append(teams, *team)
		}
		filled++
	}
	log.Printf("[domain] логотипы: +%d, без логотипа %d", filled, failed)
	return teams
}
