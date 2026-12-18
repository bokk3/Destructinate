import type { ApiClient, LeaderboardEntry, PlayerProfile } from '../net/ApiClient';
import type { GameRenderer, ProjectedScreenPos } from '../render/GameRenderer';
import { CellKind } from '../sim/CityTypes';
import type { Simulation } from '../sim/Simulation';
import { getComboMultiplier, xpForLevel } from '../sim/progression';
import type { DestructionEvent, HeroActionEvent } from '../sim/protocol';
import type { RunMode } from '../sim/types';

const XP_POPUP_POOL_SIZE = 24;

interface PopupSlot {
  el: HTMLDivElement;
  active: boolean;
  wx: number;
  wy: number;
  wz: number;
  age: number;
  maxAge: number;
}

export interface HudCallbacks {
  onToggleMode: () => void;
  onNewCity: () => void;
  onToggleMute: () => boolean;
  onPlayAgain: () => void;
  onPlaySeed: (seed: number) => void;
  onSwitchToSandbox: () => void;
  onModalVisibilityChange: (open: boolean) => void;
  getCurrentRunId: () => string;
  getLatestSim: () => Simulation;
}

function formatTime(seconds: number): string {
  const ceilSec = Math.max(0, Math.ceil(seconds));
  const mins = Math.floor(ceilSec / 60);
  const secs = ceilSec % 60;
  return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
}

function formatSeedHex(seed: number): string {
  return `#${(seed >>> 0).toString(16).toUpperCase().slice(0, 6)}`;
}

export class HudController {
  private readonly api: ApiClient;
  private readonly callbacks: HudCallbacks;

  private readonly scoreValueEl: HTMLElement;
  private readonly levelBadgeEl: HTMLElement;
  private readonly xpFillEl: HTMLElement;
  private readonly buildingsCountEl: HTMLElement;
  private readonly timerPillEl: HTMLElement;
  private readonly timerValueEl: HTMLElement;
  private readonly timeBonusEl: HTMLElement;

  private readonly btnModeEl: HTMLButtonElement;
  private readonly btnNewCityEl: HTMLButtonElement;
  private readonly btnLeaderboardEl: HTMLButtonElement;
  private readonly btnMuteEl: HTMLButtonElement;

  private readonly comboCardEl: HTMLElement;
  private readonly comboMultEl: HTMLElement;
  private readonly comboCountEl: HTMLElement;
  private readonly comboFillEl: HTMLElement;

  private readonly levelUpBannerEl: HTMLElement;
  private readonly levelUpTitleEl: HTMLElement;

  // Modal & Persistence Refs
  private readonly modalEl: HTMLElement;
  private readonly tabSummaryEl: HTMLButtonElement;
  private readonly tabLeaderboardEl: HTMLButtonElement;
  private readonly panelSummaryEl: HTMLElement;
  private readonly panelLeaderboardEl: HTMLElement;
  private readonly btnCloseModalEl: HTMLButtonElement;

  private readonly summaryKickerEl: HTMLElement;
  private readonly summaryScoreEl: HTMLElement;
  private readonly summaryRankPillEl: HTMLElement;
  private readonly summaryComboEl: HTMLElement;
  private readonly summaryBuildingsEl: HTMLElement;
  private readonly summaryLevelEl: HTMLElement;
  private readonly summarySeedEl: HTMLElement;
  private readonly handleInputEl: HTMLInputElement;
  private readonly btnSaveHandleEl: HTMLButtonElement;
  private readonly careerStatsEl: HTMLElement;
  private readonly btnSubmitCurrentEl: HTMLButtonElement;

  private readonly lbStatusEl: HTMLElement;
  private readonly lbListEl: HTMLElement;

  private readonly popupSlots: PopupSlot[] = [];
  private popupCursor = 0;
  private readonly projScratch: ProjectedScreenPos = { x: 0, y: 0, visible: false };

  private lastScore = -1;
  private lastLevel = -1;
  private lastXpPct = -1;
  private lastBuildings = -1;
  private lastTimerText = '';
  private lastTimerUrgent = false;
  private lastMode: RunMode | null = null;
  private lastCombo = -1;
  private lastRunFinished = false;

  private prevXpSnapshot = 0;
  private levelUpBannerTimer = 0;
  private timeBonusTimer = 0;
  private modalOpen = false;
  private currentRunSubmitted = false;

  constructor(api: ApiClient, callbacks: HudCallbacks, initialMuted: boolean) {
    this.api = api;
    this.callbacks = callbacks;

    this.scoreValueEl = this.req('hud-score');
    this.levelBadgeEl = this.req('hud-level');
    this.xpFillEl = this.req('hud-xp-fill');
    this.buildingsCountEl = this.req('hud-buildings');
    this.timerPillEl = this.req('hud-timer-pill');
    this.timerValueEl = this.req('hud-timer');
    this.timeBonusEl = this.req('hud-time-bonus');

    this.btnModeEl = this.req('btn-mode') as HTMLButtonElement;
    this.btnNewCityEl = this.req('btn-new-city') as HTMLButtonElement;
    this.btnLeaderboardEl = this.req('btn-leaderboard') as HTMLButtonElement;
    this.btnMuteEl = this.req('btn-mute') as HTMLButtonElement;

    this.comboCardEl = this.req('combo-card');
    this.comboMultEl = this.req('combo-mult');
    this.comboCountEl = this.req('combo-count');
    this.comboFillEl = this.req('combo-bar-fill');

    this.levelUpBannerEl = this.req('levelup-banner');
    this.levelUpTitleEl = this.req('levelup-title');

    this.modalEl = this.req('run-summary-card');
    this.tabSummaryEl = this.req('tab-summary') as HTMLButtonElement;
    this.tabLeaderboardEl = this.req('tab-leaderboard') as HTMLButtonElement;
    this.panelSummaryEl = this.req('tab-panel-summary');
    this.panelLeaderboardEl = this.req('tab-panel-leaderboard');
    this.btnCloseModalEl = this.req('btn-close-modal') as HTMLButtonElement;

    this.summaryKickerEl = this.req('summary-kicker');
    this.summaryScoreEl = this.req('summary-score');
    this.summaryRankPillEl = this.req('summary-rank-pill');
    this.summaryComboEl = this.req('summary-combo');
    this.summaryBuildingsEl = this.req('summary-buildings');
    this.summaryLevelEl = this.req('summary-level');
    this.summarySeedEl = this.req('summary-seed');
    this.handleInputEl = this.req('handle-input') as HTMLInputElement;
    this.btnSaveHandleEl = this.req('btn-save-handle') as HTMLButtonElement;
    this.careerStatsEl = this.req('career-stats');
    this.btnSubmitCurrentEl = this.req('btn-submit-current') as HTMLButtonElement;

    this.lbStatusEl = this.req('leaderboard-status');
    this.lbListEl = this.req('leaderboard-list');

    const popupLayer = this.req('xp-popup-layer');
    for (let i = 0; i < XP_POPUP_POOL_SIZE; i++) {
      const el = document.createElement('div');
      el.className = 'xp-popup';
      el.style.opacity = '0';
      popupLayer.appendChild(el);
      this.popupSlots.push({
        el,
        active: false,
        wx: 0,
        wy: 0,
        wz: 0,
        age: 0,
        maxAge: 0.9,
      });
    }

    this.handleInputEl.value = this.api.getHandle();
    this.updateCareerDisplay(this.api.getCachedProfile());
    this.syncMuteButton(initialMuted);

    const bindBtn = (el: HTMLElement, fn: () => void) => {
      el.addEventListener('pointerdown', (e) => {
        e.stopPropagation();
      });
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        fn();
      });
    };

    bindBtn(this.btnModeEl, callbacks.onToggleMode);
    bindBtn(this.btnNewCityEl, callbacks.onNewCity);
    bindBtn(this.btnLeaderboardEl, () => {
      this.openModal('leaderboard', this.callbacks.getLatestSim());
    });
    bindBtn(this.btnMuteEl, () => {
      const nextMuted = callbacks.onToggleMute();
      this.syncMuteButton(nextMuted);
    });

    bindBtn(this.tabSummaryEl, () => this.switchTab('summary'));
    bindBtn(this.tabLeaderboardEl, () => {
      this.switchTab('leaderboard');
      void this.refreshLeaderboard();
    });
    bindBtn(this.btnCloseModalEl, () => this.closeModal());
    bindBtn(this.req('btn-refresh-lb'), () => {
      void this.refreshLeaderboard();
    });

    bindBtn(this.btnSaveHandleEl, () => {
      void this.saveCallsign();
    });
    this.handleInputEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        void this.saveCallsign();
      }
    });

    bindBtn(this.btnSubmitCurrentEl, () => {
      void this.submitRun(this.callbacks.getLatestSim());
    });
    bindBtn(this.req('btn-play-again'), () => {
      this.closeModal();
      callbacks.onPlayAgain();
    });
    bindBtn(this.req('btn-play-same-seed'), () => {
      const seed = this.callbacks.getLatestSim().state.seed;
      this.closeModal();
      callbacks.onPlaySeed(seed);
    });
    bindBtn(this.req('btn-switch-sandbox'), () => {
      this.closeModal();
      callbacks.onSwitchToSandbox();
    });
  }

  private req(id: string): HTMLElement {
    const el = document.getElementById(id);
    if (!el) {
      throw new Error(`Missing HUD element #${id}`);
    }
    return el;
  }

  private syncMuteButton(muted: boolean): void {
    this.btnMuteEl.textContent = muted ? 'MUTED' : 'SOUND';
    this.btnMuteEl.classList.toggle('is-muted', muted);
  }

  private updateCareerDisplay(profile: PlayerProfile): void {
    this.careerStatsEl.textContent = `CAREER LV.${profile.level} · ${profile.total_xp.toLocaleString()} XP · BEST ${profile.best_score.toLocaleString()}`;
  }

  async refreshCareerProfile(): Promise<void> {
    const { profile } = await this.api.loadProfile();
    this.handleInputEl.value = profile.handle || this.api.getHandle();
    this.updateCareerDisplay(profile);
  }

  private switchTab(tab: 'summary' | 'leaderboard'): void {
    const isSummary = tab === 'summary';
    this.tabSummaryEl.classList.toggle('active', isSummary);
    this.tabLeaderboardEl.classList.toggle('active', !isSummary);
    this.panelSummaryEl.classList.toggle('active', isSummary);
    this.panelLeaderboardEl.classList.toggle('active', !isSummary);
  }

  private openModal(tab: 'summary' | 'leaderboard', sim: Simulation): void {
    this.modalOpen = true;
    this.modalEl.classList.add('visible');
    this.callbacks.onModalVisibilityChange(true);
    this.populateSummaryStats(sim);
    this.switchTab(tab);
    if (tab === 'leaderboard') {
      void this.refreshLeaderboard();
    }
  }

  private closeModal(): void {
    this.modalOpen = false;
    this.modalEl.classList.remove('visible');
    this.callbacks.onModalVisibilityChange(false);
  }

  private populateSummaryStats(sim: Simulation): void {
    const p = sim.state.player;
    const finished = sim.state.runFinished;

    this.btnCloseModalEl.classList.toggle('hidden', finished);
    this.summaryKickerEl.textContent = finished
      ? 'CARNAGE BLITZ COMPLETE'
      : sim.state.mode === 'blitz'
        ? 'ACTIVE BLITZ RUN & CAREER'
        : 'SANDBOX RUN & CAREER';

    this.summaryScoreEl.textContent = p.score.toLocaleString();
    this.summaryComboEl.textContent = `${p.maxCombo}x`;
    this.summaryBuildingsEl.textContent = `${p.buildingsCollapsed}`;
    this.summaryLevelEl.textContent = `LV.${p.level}`;
    this.summarySeedEl.textContent = formatSeedHex(sim.state.seed);

    const canManualSubmit = !finished && !this.currentRunSubmitted && p.score > 0;
    this.btnSubmitCurrentEl.classList.toggle('hidden', !canManualSubmit);

    this.updateCareerDisplay(this.api.getCachedProfile());
  }

  private async saveCallsign(): Promise<void> {
    const nextHandle = this.api.setHandle(this.handleInputEl.value);
    this.handleInputEl.value = nextHandle;
    const sim = this.callbacks.getLatestSim();
    if (this.currentRunSubmitted || sim.state.runFinished) {
      await this.submitRun(sim);
    } else {
      this.summaryRankPillEl.textContent = `CALLSIGN SET: ${nextHandle}`;
      this.summaryRankPillEl.classList.remove('is-best');
    }
  }

  private async submitRun(sim: Simulation): Promise<void> {
    const p = sim.state.player;
    const handle = this.api.setHandle(this.handleInputEl.value);
    this.handleInputEl.value = handle;

    this.summaryRankPillEl.textContent = 'SUBMITTING SCORE...';
    this.summaryRankPillEl.classList.remove('is-best');

    const res = await this.api.submitScore({
      id: this.callbacks.getCurrentRunId(),
      playerId: this.api.playerId,
      handle,
      seed: sim.state.seed | 0,
      score: Math.max(0, Math.round(p.score)),
      maxCombo: Math.max(0, Math.round(p.maxCombo)),
      buildingsCollapsed: Math.max(0, Math.round(p.buildingsCollapsed)),
      xpEarned: Math.max(0, Math.round(p.xp)),
    });

    this.currentRunSubmitted = true;
    this.btnSubmitCurrentEl.classList.add('hidden');
    this.updateCareerDisplay(res.profile);

    if (res.offline) {
      this.summaryRankPillEl.textContent = res.isNewBest
        ? 'NEW LOCAL BEST (OFFLINE)'
        : 'SAVED LOCALLY (OFFLINE)';
      this.summaryRankPillEl.classList.toggle('is-best', res.isNewBest);
    } else {
      const rankLabel = res.rank !== null ? `GLOBAL RANK #${res.rank}` : 'SUBMITTED';
      this.summaryRankPillEl.textContent = res.isNewBest
        ? `${rankLabel} · NEW PERSONAL BEST!`
        : rankLabel;
      this.summaryRankPillEl.classList.toggle('is-best', res.isNewBest);
      if (this.modalOpen && this.panelLeaderboardEl.classList.contains('active')) {
        void this.refreshLeaderboard();
      }
    }
  }

  async refreshLeaderboard(): Promise<void> {
    this.lbStatusEl.textContent = 'LOADING TOP 25...';
    const { entries, offline } = await this.api.loadLeaderboard();

    this.lbListEl.replaceChildren();
    if (offline) {
      this.lbStatusEl.textContent = 'OFFLINE (RUN WRANGLER DEV FOR D1)';
      const empty = document.createElement('div');
      empty.className = 'lb-empty';
      empty.textContent =
        'Leaderboard API unreachable in standalone mode. Run `npm run cf:dev` or deploy to Cloudflare Workers + D1.';
      this.lbListEl.appendChild(empty);
      return;
    }

    this.lbStatusEl.textContent = `GLOBAL TOP ${entries.length || 25}`;
    if (entries.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'lb-empty';
      empty.textContent = 'No runs recorded yet. Smash a city to claim #1!';
      this.lbListEl.appendChild(empty);
      return;
    }

    for (let i = 0; i < entries.length; i++) {
      this.lbListEl.appendChild(this.createLeaderboardRow(entries[i], i + 1));
    }
  }

  private createLeaderboardRow(entry: LeaderboardEntry, rank: number): HTMLDivElement {
    const row = document.createElement('div');
    row.className =
      entry.player_id === this.api.playerId ? 'lb-row is-me' : 'lb-row';

    const rankEl = document.createElement('div');
    rankEl.className = 'lb-rank';
    rankEl.textContent = `#${rank}`;

    const heroEl = document.createElement('div');
    heroEl.className = 'lb-hero';

    const nameEl = document.createElement('div');
    nameEl.className = 'lb-name';
    nameEl.textContent = entry.handle;

    const metaEl = document.createElement('div');
    metaEl.className = 'lb-meta';
    metaEl.textContent = `${entry.max_combo}x combo · ${entry.buildings_collapsed} collapsed`;
    heroEl.append(nameEl, metaEl);

    const scoreEl = document.createElement('div');
    scoreEl.className = 'lb-score';
    scoreEl.textContent = entry.score.toLocaleString();

    const seedBtn = document.createElement('button');
    seedBtn.type = 'button';
    seedBtn.className = 'lb-seed-btn';
    seedBtn.textContent = formatSeedHex(entry.seed);
    seedBtn.title = 'Play this exact city seed';
    seedBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
    seedBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.closeModal();
      this.callbacks.onPlaySeed(entry.seed >>> 0);
    });

    row.append(rankEl, heroEl, scoreEl, seedBtn);
    return row;
  }

  resetForNewRun(sim: Simulation): void {
    this.prevXpSnapshot = sim.state.player.xp;
    this.lastScore = -1;
    this.lastLevel = -1;
    this.lastXpPct = -1;
    this.lastBuildings = -1;
    this.lastCombo = -1;
    this.lastRunFinished = false;
    this.currentRunSubmitted = false;
    this.summaryRankPillEl.textContent = 'READY TO SMASH';
    this.summaryRankPillEl.classList.remove('is-best');
    this.closeModal();
    this.levelUpBannerEl.classList.remove('visible');
    this.levelUpBannerTimer = 0;
    for (let i = 0; i < this.popupSlots.length; i++) {
      this.popupSlots[i].active = false;
      this.popupSlots[i].el.style.opacity = '0';
    }
  }

  private spawnPopup(
    text: string,
    wx: number,
    wy: number,
    wz: number,
    variant: 'normal' | 'gold' | 'cyan' | 'collapse'
  ): void {
    const slot = this.popupSlots[this.popupCursor];
    this.popupCursor = (this.popupCursor + 1) % XP_POPUP_POOL_SIZE;

    slot.active = true;
    slot.wx = wx;
    slot.wy = wy;
    slot.wz = wz;
    slot.age = 0;
    slot.maxAge = variant === 'collapse' ? 1.55 : 0.92;

    slot.el.textContent = text;
    slot.el.className = `xp-popup ${variant}`;
  }

  update(
    sim: Simulation,
    renderer: GameRenderer,
    destructionEvents: readonly DestructionEvent[],
    actionEvents: readonly HeroActionEvent[],
    dt: number
  ): void {
    const p = sim.state.player;

    // 1. Floating XP popups from events & XP delta
    const xpDelta = p.xp - this.prevXpSnapshot;
    this.prevXpSnapshot = p.xp;

    let sawCollapse = false;
    for (let i = 0; i < actionEvents.length; i++) {
      const ev = actionEvents[i];
      if (ev.type === 'building_collapse') {
        sawCollapse = true;
        this.spawnPopup(
          `+${ev.power * 500} XP COLLAPSE!${sim.state.mode === 'blitz' ? ' +8s' : ''}`,
          ev.pos[0],
          ev.pos[1] + 2.5,
          ev.pos[2],
          'collapse'
        );
        if (sim.state.mode === 'blitz') {
          this.timeBonusTimer = 1.4;
          this.timeBonusEl.textContent = `+${ev.power * 8}s`;
          this.timeBonusEl.classList.add('visible');
        }
      } else if (ev.type === 'level_up') {
        this.levelUpTitleEl.textContent = `LEVEL ${Math.round(ev.power)} HERO UPGRADE!`;
        this.levelUpBannerEl.classList.add('visible');
        this.levelUpBannerTimer = 2.4;
      }
    }

    if (destructionEvents.length > 0 && xpDelta > 0 && !sawCollapse) {
      let sumX = 0;
      let sumY = 0;
      let sumZ = 0;
      let hasCar = false;
      let hasHydrant = false;

      for (let i = 0; i < destructionEvents.length; i++) {
        const cid = destructionEvents[i].cellId;
        sumX += sim.city.cx[cid];
        sumY += sim.city.cy[cid];
        sumZ += sim.city.cz[cid];
        const kind = sim.city.kind[cid];
        if (kind === CellKind.Car) hasCar = true;
        else if (kind === CellKind.Hydrant) hasHydrant = true;
      }

      const inv = 1 / destructionEvents.length;
      const cx = sumX * inv;
      const cy = sumY * inv + 1.4;
      const cz = sumZ * inv;

      if (hasCar) {
        this.spawnPopup(`+${xpDelta} XP CAR LAUNCH!`, cx, cy, cz, 'gold');
      } else if (hasHydrant) {
        this.spawnPopup(`+${xpDelta} XP GEYSER!`, cx, cy, cz, 'cyan');
      } else {
        this.spawnPopup(`+${xpDelta} XP`, cx, cy, cz, xpDelta >= 150 ? 'gold' : 'normal');
      }
    }

    // Step & project floating popups
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    for (let i = 0; i < this.popupSlots.length; i++) {
      const slot = this.popupSlots[i];
      if (!slot.active) continue;

      slot.age += dt;
      if (slot.age >= slot.maxAge) {
        slot.active = false;
        slot.el.style.opacity = '0';
        continue;
      }

      const t = slot.age / slot.maxAge;
      const floatY = slot.wy + t * 4.2;
      renderer.projectWorldToScreen(slot.wx, floatY, slot.wz, vw, vh, this.projScratch);
      if (!this.projScratch.visible) {
        slot.el.style.opacity = '0';
        continue;
      }

      const scale = t < 0.16 ? 0.7 + (t / 0.16) * 0.52 : 1.22 - t * 0.25;
      const alpha = t > 0.65 ? Math.max(0, (1 - t) / 0.35) : 1.0;
      slot.el.style.transform = `translate3d(${this.projScratch.x.toFixed(1)}px, ${this.projScratch.y.toFixed(1)}px, 0) translate(-50%, -50%) scale(${scale.toFixed(2)})`;
      slot.el.style.opacity = `${alpha.toFixed(2)}`;
    }

    // 2. Score / Level / XP bar
    if (p.score !== this.lastScore) {
      this.lastScore = p.score;
      this.scoreValueEl.textContent = p.score.toLocaleString();
    }

    if (p.level !== this.lastLevel) {
      this.lastLevel = p.level;
      this.levelBadgeEl.textContent = `LV.${p.level}`;
    }

    const curFloor = xpForLevel(p.level);
    const nextFloor = xpForLevel(p.level + 1);
    const xpPct = Math.max(
      0,
      Math.min(100, Math.round(((p.xp - curFloor) / Math.max(1, nextFloor - curFloor)) * 100))
    );
    if (xpPct !== this.lastXpPct) {
      this.lastXpPct = xpPct;
      this.xpFillEl.style.width = `${xpPct}%`;
    }

    if (p.buildingsCollapsed !== this.lastBuildings) {
      this.lastBuildings = p.buildingsCollapsed;
      this.buildingsCountEl.textContent = `${p.buildingsCollapsed} COLLAPSED`;
    }

    // 3. Mode & Timer Pill
    if (sim.state.mode !== this.lastMode) {
      this.lastMode = sim.state.mode;
      this.btnModeEl.textContent = sim.state.mode === 'blitz' ? 'BLITZ' : 'SANDBOX';
      this.btnModeEl.classList.toggle('is-sandbox', sim.state.mode === 'sandbox');
    }

    const timerText =
      sim.state.mode === 'blitz' ? formatTime(sim.state.timeRemaining) : 'FREE ROAM';
    if (timerText !== this.lastTimerText) {
      this.lastTimerText = timerText;
      this.timerValueEl.textContent = timerText;
    }

    const isUrgent =
      sim.state.mode === 'blitz' && sim.state.timeRemaining <= 15 && !sim.state.runFinished;
    if (isUrgent !== this.lastTimerUrgent) {
      this.lastTimerUrgent = isUrgent;
      this.timerPillEl.classList.toggle('urgent', isUrgent);
    }

    if (this.timeBonusTimer > 0) {
      this.timeBonusTimer = Math.max(0, this.timeBonusTimer - dt);
      if (this.timeBonusTimer === 0) {
        this.timeBonusEl.classList.remove('visible');
      }
    }

    // 4. Combo Multiplier Widget
    if (p.combo !== this.lastCombo) {
      this.lastCombo = p.combo;
      const visible = p.combo >= 2;
      this.comboCardEl.classList.toggle('visible', visible);
      if (visible) {
        const mult = getComboMultiplier(p.combo);
        this.comboMultEl.textContent = `x${mult.toFixed(1)}`;
        this.comboCountEl.textContent = `${p.combo} HIT COMBO!`;
        this.comboCardEl.classList.toggle('tier-high', p.combo >= 12);
        this.comboCardEl.classList.toggle('tier-ultra', p.combo >= 28);
      }
    }
    if (p.combo >= 2) {
      const pct = Math.max(0, Math.min(100, (p.comboTimer / 3.2) * 100));
      this.comboFillEl.style.width = `${pct.toFixed(1)}%`;
    }

    // 5. Level-Up Toast Banner
    if (this.levelUpBannerTimer > 0) {
      this.levelUpBannerTimer = Math.max(0, this.levelUpBannerTimer - dt);
      if (this.levelUpBannerTimer === 0) {
        this.levelUpBannerEl.classList.remove('visible');
      }
    }

    // 6. Auto-open Summary & submit score when Blitz timer finishes
    if (sim.state.runFinished !== this.lastRunFinished) {
      this.lastRunFinished = sim.state.runFinished;
      if (sim.state.runFinished) {
        this.openModal('summary', sim);
        if (!this.currentRunSubmitted) {
          void this.submitRun(sim);
        }
      } else {
        this.btnCloseModalEl.classList.remove('hidden');
      }
    }
  }
}
