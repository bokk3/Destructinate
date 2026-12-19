import type {
  ApiClient,
  LeaderboardEntry,
  PlayerProfile,
  ScoreboardCareerEntry,
  ScoreboardPayload,
  ScoreboardPvpEntry,
} from '../net/ApiClient';
import {
  ACHIEVEMENTS,
  MISSIONS,
} from '../shared/missionsAndAchievements';
import type {
  PvpLobbyRoom,
  PvpLobbySnapshot,
  PvpRosterPlayer,
} from '../net/PvpProtocol';
import type {
  GameRenderer,
  ProjectedLookPos,
  ProjectedScreenPos,
} from '../render/GameRenderer';
import { ARENA_HALF_EXTENT, BLOCK_PITCH, CELL_SIZE } from '../shared/constants';
import { getHeroPalette } from '../shared/heroPalettes';
import { CellKind } from '../sim/CityTypes';
import {
  DISTRICT_LIST,
  getDistrictAtWorldPos,
  getDistrictForBlock,
  worldToBlockCoord,
  type DistrictId,
} from '../sim/DistrictBiomes';
import type { Simulation } from '../sim/Simulation';
import {
  ABILITY_LABEL,
  abilitiesUnlockedAt,
  getComboMultiplier,
  xpForLevel,
} from '../sim/progression';
import type { DestructionEvent, HeroActionEvent } from '../sim/protocol';
import type { RunMode } from '../sim/types';

const XP_POPUP_POOL_SIZE = 24;
const PVP_NAMEPLATE_POOL_SIZE = 20;

type PopupVariant = 'normal' | 'gold' | 'cyan' | 'collapse' | 'damage';

interface PopupSlot {
  el: HTMLDivElement;
  active: boolean;
  wx: number;
  wy: number;
  wz: number;
  age: number;
  maxAge: number;
}

interface NameplateSlot {
  root: HTMLDivElement;
  dotEl: HTMLSpanElement;
  nameEl: HTMLSpanElement;
  hpFillEl: HTMLDivElement;
  hpValEl: HTMLSpanElement;
  lastHandle: string;
  lastSlot: number;
  lastHp: number;
}

export interface HudCallbacks {
  onToggleMode: () => void;
  onNewCity: () => void;
  onToggleMute: () => boolean;
  onToggleMusic: () => boolean;
  onPlayAgain: () => void;
  onPlaySeed: (seed: number) => void;
  onSwitchToSandbox: () => void;
  onModalVisibilityChange: (open: boolean) => void;
  getCurrentRunId: () => string;
  getLatestSim: () => Simulation;
  onPvpQuickMatch: (
    onStatus: (title: string, sub: string) => void,
    isCancelled: () => boolean
  ) => Promise<void>;
  onPvpCreatePublicRoom: (
    roomName: string,
    maxPlayers: number,
    targetKos: number
  ) => Promise<string>;
  onPvpCreatePrivateRoom: () => Promise<string>;
  onPvpJoinCode: (code: string) => Promise<boolean>;
  onPvpFetchLobbies: () => Promise<PvpLobbySnapshot>;
  onPvpSubscribeLobbies: (onUpdate: (rooms: PvpLobbyRoom[]) => void) => () => void;
  onPvpLeave: () => Promise<void>;
  onPvpRematch: () => void;
  onHandleChanged: (newHandle: string) => void;
  onAccountProfileSynced: (profile: PlayerProfile, isLogout: boolean) => void;
  isPvpHost: () => boolean;
  isPvpInMatch: () => boolean;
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

function getCareerTitle(level: number): string {
  if (level >= 15) return 'OMEGA';
  if (level >= 10) return 'CATACLYSM';
  if (level >= 6) return 'TITAN';
  if (level >= 3) return 'VANGUARD';
  return 'ROOKIE';
}

export class HudController {
  private readonly api: ApiClient;
  private readonly callbacks: HudCallbacks;

  private readonly scoreValueEl: HTMLElement;
  private readonly levelBadgeEl: HTMLElement;
  private readonly rankTitleEl: HTMLElement;
  private readonly xpFillEl: HTMLElement;
  private readonly buildingsCountEl: HTMLElement;
  private readonly timerPillEl: HTMLElement;
  private readonly timerValueEl: HTMLElement;
  private readonly timeBonusEl: HTMLElement;

  private readonly btnModeEl: HTMLButtonElement;
  private readonly btnNewCityEl: HTMLButtonElement;
  private readonly btnLeaderboardEl: HTMLButtonElement;
  private readonly btnMissionsEl: HTMLButtonElement;
  private readonly btnMusicEl: HTMLButtonElement;
  private readonly btnMuteEl: HTMLButtonElement;
  private readonly btnPvpEl: HTMLButtonElement;
  private readonly btnAccountEl: HTMLButtonElement;

  private readonly accountModalEl: HTMLElement;
  private readonly accountTabsEl: HTMLElement;
  private readonly accountModalTitleEl: HTMLElement;
  private readonly accTabLoginEl: HTMLButtonElement;
  private readonly accTabRegisterEl: HTMLButtonElement;
  private readonly btnCloseAccountEl: HTMLButtonElement;
  private readonly accViewGuestEl: HTMLElement;
  private readonly accViewSignedInEl: HTMLElement;
  private readonly accAuthFormEl: HTMLFormElement;
  private readonly accUsernameEl: HTMLInputElement;
  private readonly accPasswordEl: HTMLInputElement;
  private readonly accHandleWrapEl: HTMLElement;
  private readonly accRegisterHandleEl: HTMLInputElement;
  private readonly accStatusMsgEl: HTMLElement;
  private readonly btnAccSubmitEl: HTMLButtonElement;
  private readonly accSignedUsernameEl: HTMLElement;
  private readonly accCareerStripEl: HTMLElement;
  private readonly accProfileHandleEl: HTMLInputElement;
  private readonly btnAccSaveHandleEl: HTMLButtonElement;
  private readonly accProfileStatusEl: HTMLElement;
  private readonly btnAccLogoutEl: HTMLButtonElement;

  private readonly hudColorDotEl: HTMLElement;
  private readonly hudHpFillEl: HTMLElement;
  private readonly hudHpTextEl: HTMLElement;
  private readonly hudKoStatusEl: HTMLElement;
  private readonly damageFlashEl: HTMLElement;

  private readonly pvpRosterCardEl: HTMLElement;
  private readonly pvpRoomBadgeEl: HTMLElement;
  private readonly btnPvpCopyCodeEl: HTMLButtonElement;
  private readonly pvpPingBadgeEl: HTMLElement;
  private readonly pvpGoalLineEl: HTMLElement;
  private readonly pvpRosterRowsEl: HTMLElement;
  private readonly btnPvpLeaveEl: HTMLButtonElement;

  private readonly pvpModalEl: HTMLElement;
  private readonly pvpTabQuickEl: HTMLButtonElement;
  private readonly pvpTabLobbiesEl: HTMLButtonElement;
  private readonly pvpTabPrivateEl: HTMLButtonElement;
  private readonly pvpPanelQuickEl: HTMLElement;
  private readonly pvpPanelLobbiesEl: HTMLElement;
  private readonly pvpPanelPrivateEl: HTMLElement;
  private readonly pvpOnlineBadgeEl: HTMLElement;
  private readonly btnClosePvpEl: HTMLButtonElement;
  private readonly pvpHandleInputEl: HTMLInputElement;
  private readonly btnPvpSaveHandleEl: HTMLButtonElement;
  private readonly btnPvpQuickStartEl: HTMLButtonElement;
  private readonly pvpQuickStatusTitleEl: HTMLElement;
  private readonly pvpQuickStatusSubEl: HTMLElement;
  private readonly btnPvpQuickCloseEl: HTMLButtonElement;
  private readonly btnPvpQuickCancelEl: HTMLButtonElement;
  private readonly pvpLobbyStatusEl: HTMLElement;
  private readonly btnPvpRefreshLobbiesEl: HTMLButtonElement;
  private readonly pvpLobbyListEl: HTMLElement;
  private readonly pvpRoomNameInputEl: HTMLInputElement;
  private readonly pvpMaxPlayersSelectEl: HTMLSelectElement;
  private readonly pvpTargetKosSelectEl: HTMLSelectElement;
  private readonly btnPvpCreateRoomEl: HTMLButtonElement;
  private readonly btnPvpHostPrivateEl: HTMLButtonElement;
  private readonly pvpPrivateCodeEl: HTMLElement;
  private readonly btnPvpShareLinkEl: HTMLButtonElement;
  private readonly pvpJoinCodeInputEl: HTMLInputElement;
  private readonly btnPvpJoinCodeEl: HTMLButtonElement;
  private readonly pvpPrivateStatusEl: HTMLElement;

  private readonly pvpVictoryCardEl: HTMLElement;
  private readonly pvpVictoryKickerEl: HTMLElement;
  private readonly pvpVictoryWinnerEl: HTMLElement;
  private readonly pvpVictoryBoardEl: HTMLElement;
  private readonly btnPvpRematchEl: HTMLButtonElement;
  private readonly btnPvpVictoryLeaveEl: HTMLButtonElement;

  private readonly radarCanvas: HTMLCanvasElement;
  private readonly radarCtx: CanvasRenderingContext2D | null;
  private readonly integrityBoxEl: HTMLElement;
  private readonly integrityTextEl: HTMLElement;
  private readonly integrityFillEl: HTMLElement;
  private readonly styleCalloutEl: HTMLElement;

  private readonly comboCardEl: HTMLElement;
  private readonly comboMultEl: HTMLElement;
  private readonly comboCountEl: HTMLElement;
  private readonly comboFillEl: HTMLElement;

  private readonly modalEl: HTMLElement;
  private readonly tabSummaryEl: HTMLButtonElement;
  private readonly tabLeaderboardEl: HTMLButtonElement;
  private readonly tabMissionsEl: HTMLButtonElement;
  private readonly tabAchievementsEl: HTMLButtonElement;
  private readonly panelSummaryEl: HTMLElement;
  private readonly panelLeaderboardEl: HTMLElement;
  private readonly panelMissionsEl: HTMLElement;
  private readonly panelAchievementsEl: HTMLElement;
  private readonly btnCloseModalEl: HTMLButtonElement;
  private readonly sbSubRunsEl: HTMLButtonElement;
  private readonly sbSubCareerEl: HTMLButtonElement;
  private readonly sbSubPvpEl: HTMLButtonElement;
  private readonly missionsProgressLabelEl: HTMLElement;
  private readonly missionsListEl: HTMLElement;
  private readonly achievementsProgressLabelEl: HTMLElement;
  private readonly achievementsListEl: HTMLElement;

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
  private readonly nameplateSlots: NameplateSlot[] = [];
  private popupCursor = 0;
  private readonly projScratch: ProjectedScreenPos = { x: 0, y: 0, visible: false };
  private readonly lookProjScratch: ProjectedLookPos = {
    x: 0,
    y: 0,
    visible: false,
    distance: 0,
    lookDot: 0,
  };
  private readonly centerScratch: [number, number] = [0, 0];

  private lastScore = -1;
  private lastLevel = -1;
  private lastXpPct = -1;
  private lastBuildings = -1;
  private lastTimerText = '';
  private lastTimerUrgent = false;
  private lastMode: RunMode | null = null;
  private lastCombo = -1;
  private lastRunFinished = false;
  private lastIntegrityPct = -1;
  private lastIntegrityVisible = false;
  private lastHpRounded = -1;
  private lastColorSlot = -1;
  private lastShielded = false;
  private lastKoText = '';
  private lastDistrictId: DistrictId | null = null;

  private readonly btnWorldMapEl: HTMLButtonElement;
  private readonly hudDistrictDotEl: HTMLElement;
  private readonly hudDistrictNameEl: HTMLElement;
  private readonly worldMapModalEl: HTMLElement;
  private readonly btnCloseWorldMapEl: HTMLButtonElement;
  private readonly worldMapCanvas: HTMLCanvasElement;
  private readonly worldMapCtx: CanvasRenderingContext2D | null;
  private readonly worldMapSubtitleEl: HTMLElement;
  private readonly worldMapListEl: HTMLElement;
  private worldMapOpen = false;

  private prevXpSnapshot = 0;
  private timeBonusTimer = 0;
  private styleCalloutTimer = 0;
  private damageFlashTimer = 0;
  private xpPopupCooldown = 0;
  private pendingPopupXp = 0;
  private pendingPopupX = 0;
  private pendingPopupY = 0;
  private pendingPopupZ = 0;
  private pendingPopupVariant: PopupVariant = 'normal';
  private pendingPopupLabel = '';
  private radarFrameCounter = 0;
  private modalOpen = false;
  private pvpModalOpen = false;
  private pvpVictoryOpen = false;
  private accountModalOpen = false;
  private accountAuthMode: 'login' | 'register' = 'login';
  private activeScoreboardSub: 'runs' | 'career' | 'pvp' = 'runs';
  private cachedScoreboard: ScoreboardPayload = { topRuns: [], topCareer: [], topPvp: [] };
  private scoreboardOffline = false;
  private currentRoomCode = '';
  private quickSearchGen = 0;
  private quickSearchCancelled = false;
  private lobbyUnsubscribe: (() => void) | null = null;
  private currentRunSubmitted = false;

  constructor(
    api: ApiClient,
    callbacks: HudCallbacks,
    initialMuted: boolean,
    initialMusicMuted: boolean
  ) {
    this.api = api;
    this.callbacks = callbacks;

    this.scoreValueEl = this.req('hud-score');
    this.levelBadgeEl = this.req('hud-level');
    this.rankTitleEl = this.req('hud-rank-title');
    this.xpFillEl = this.req('hud-xp-fill');
    this.buildingsCountEl = this.req('hud-buildings');
    this.timerPillEl = this.req('hud-timer-pill');
    this.timerValueEl = this.req('hud-timer');
    this.timeBonusEl = this.req('hud-time-bonus');

    this.btnModeEl = this.req('btn-mode') as HTMLButtonElement;
    this.btnNewCityEl = this.req('btn-new-city') as HTMLButtonElement;
    this.btnLeaderboardEl = this.req('btn-leaderboard') as HTMLButtonElement;
    this.btnMissionsEl = this.req('btn-missions') as HTMLButtonElement;
    this.btnMusicEl = this.req('btn-music') as HTMLButtonElement;
    this.btnMuteEl = this.req('btn-mute') as HTMLButtonElement;
    this.btnPvpEl = this.req('btn-pvp') as HTMLButtonElement;
    this.btnAccountEl = this.req('btn-account') as HTMLButtonElement;

    this.accountModalEl = this.req('account-modal');
    this.accountTabsEl = this.req('account-tabs');
    this.accountModalTitleEl = this.req('account-modal-title');
    this.accTabLoginEl = this.req('acc-tab-login') as HTMLButtonElement;
    this.accTabRegisterEl = this.req('acc-tab-register') as HTMLButtonElement;
    this.btnCloseAccountEl = this.req('btn-close-account') as HTMLButtonElement;
    this.accViewGuestEl = this.req('acc-view-guest');
    this.accViewSignedInEl = this.req('acc-view-signedin');
    this.accAuthFormEl = this.req('acc-auth-form') as HTMLFormElement;
    this.accUsernameEl = this.req('acc-username') as HTMLInputElement;
    this.accPasswordEl = this.req('acc-password') as HTMLInputElement;
    this.accHandleWrapEl = this.req('acc-handle-wrap');
    this.accRegisterHandleEl = this.req('acc-register-handle') as HTMLInputElement;
    this.accStatusMsgEl = this.req('acc-status-msg');
    this.btnAccSubmitEl = this.req('btn-acc-submit') as HTMLButtonElement;
    this.accSignedUsernameEl = this.req('acc-signed-username');
    this.accCareerStripEl = this.req('acc-career-strip');
    this.accProfileHandleEl = this.req('acc-profile-handle') as HTMLInputElement;
    this.btnAccSaveHandleEl = this.req('btn-acc-save-handle') as HTMLButtonElement;
    this.accProfileStatusEl = this.req('acc-profile-status');
    this.btnAccLogoutEl = this.req('btn-acc-logout') as HTMLButtonElement;

    this.hudColorDotEl = this.req('hud-color-dot');
    this.hudHpFillEl = this.req('hud-hp-fill');
    this.hudHpTextEl = this.req('hud-hp-text');
    this.hudKoStatusEl = this.req('hud-ko-status');
    this.damageFlashEl = this.req('pvp-damage-flash');

    this.pvpRosterCardEl = this.req('pvp-roster-card');
    this.pvpRoomBadgeEl = this.req('pvp-room-badge');
    this.btnPvpCopyCodeEl = this.req('btn-pvp-copy-code') as HTMLButtonElement;
    this.pvpPingBadgeEl = this.req('pvp-ping-badge');
    this.pvpGoalLineEl = this.req('pvp-goal-line');
    this.pvpRosterRowsEl = this.req('pvp-roster-rows');
    this.btnPvpLeaveEl = this.req('btn-pvp-leave') as HTMLButtonElement;

    this.pvpModalEl = this.req('pvp-modal');
    this.pvpTabQuickEl = this.req('pvp-tab-quick') as HTMLButtonElement;
    this.pvpTabLobbiesEl = this.req('pvp-tab-lobbies') as HTMLButtonElement;
    this.pvpTabPrivateEl = this.req('pvp-tab-private') as HTMLButtonElement;
    this.pvpPanelQuickEl = this.req('pvp-panel-quick');
    this.pvpPanelLobbiesEl = this.req('pvp-panel-lobbies');
    this.pvpPanelPrivateEl = this.req('pvp-panel-private');
    this.pvpOnlineBadgeEl = this.req('pvp-online-badge');
    this.btnClosePvpEl = this.req('btn-close-pvp') as HTMLButtonElement;
    this.pvpHandleInputEl = this.req('pvp-handle-input') as HTMLInputElement;
    this.btnPvpSaveHandleEl = this.req('btn-pvp-save-handle') as HTMLButtonElement;
    this.btnPvpQuickStartEl = this.req('btn-pvp-quick-start') as HTMLButtonElement;
    this.pvpQuickStatusTitleEl = this.req('pvp-quick-status-title');
    this.pvpQuickStatusSubEl = this.req('pvp-quick-status-sub');
    this.btnPvpQuickCloseEl = this.req('btn-pvp-quick-close') as HTMLButtonElement;
    this.btnPvpQuickCancelEl = this.req('btn-pvp-quick-cancel') as HTMLButtonElement;
    this.pvpLobbyStatusEl = this.req('pvp-lobby-status');
    this.btnPvpRefreshLobbiesEl = this.req('btn-pvp-refresh-lobbies') as HTMLButtonElement;
    this.pvpLobbyListEl = this.req('pvp-lobby-list');
    this.pvpRoomNameInputEl = this.req('pvp-room-name-input') as HTMLInputElement;
    this.pvpMaxPlayersSelectEl = this.req('pvp-max-players-select') as HTMLSelectElement;
    this.pvpTargetKosSelectEl = this.req('pvp-target-kos-select') as HTMLSelectElement;
    this.btnPvpCreateRoomEl = this.req('btn-pvp-create-room') as HTMLButtonElement;
    this.btnPvpHostPrivateEl = this.req('btn-pvp-host-private') as HTMLButtonElement;
    this.pvpPrivateCodeEl = this.req('pvp-private-code');
    this.btnPvpShareLinkEl = this.req('btn-pvp-share-link') as HTMLButtonElement;
    this.pvpJoinCodeInputEl = this.req('pvp-join-code-input') as HTMLInputElement;
    this.btnPvpJoinCodeEl = this.req('btn-pvp-join-code') as HTMLButtonElement;
    this.pvpPrivateStatusEl = this.req('pvp-private-status');

    this.pvpVictoryCardEl = this.req('pvp-victory-card');
    this.pvpVictoryKickerEl = this.req('pvp-victory-kicker');
    this.pvpVictoryWinnerEl = this.req('pvp-victory-winner');
    this.pvpVictoryBoardEl = this.req('pvp-victory-board');
    this.btnPvpRematchEl = this.req('btn-pvp-rematch') as HTMLButtonElement;
    this.btnPvpVictoryLeaveEl = this.req('btn-pvp-victory-leave') as HTMLButtonElement;

    this.radarCanvas = this.req('city-radar') as HTMLCanvasElement;
    this.radarCtx = this.radarCanvas.getContext('2d');
    this.btnWorldMapEl = this.req('btn-world-map') as HTMLButtonElement;
    this.hudDistrictDotEl = this.req('hud-district-dot');
    this.hudDistrictNameEl = this.req('hud-district-name');
    this.worldMapModalEl = this.req('world-map-modal');
    this.btnCloseWorldMapEl = this.req('btn-close-world-map') as HTMLButtonElement;
    this.worldMapCanvas = this.req('world-map-canvas') as HTMLCanvasElement;
    this.worldMapCtx = this.worldMapCanvas.getContext('2d');
    this.worldMapSubtitleEl = this.req('wmap-subtitle');
    this.worldMapListEl = this.req('wmap-district-list');
    this.integrityBoxEl = this.req('integrity-box');
    this.integrityTextEl = this.req('integrity-text');
    this.integrityFillEl = this.req('integrity-fill');
    this.styleCalloutEl = this.req('style-callout');

    this.comboCardEl = this.req('combo-card');
    this.comboMultEl = this.req('combo-mult');
    this.comboCountEl = this.req('combo-count');
    this.comboFillEl = this.req('combo-bar-fill');

    this.modalEl = this.req('run-summary-card');
    this.tabSummaryEl = this.req('tab-summary') as HTMLButtonElement;
    this.tabLeaderboardEl = this.req('tab-leaderboard') as HTMLButtonElement;
    this.tabMissionsEl = this.req('tab-missions') as HTMLButtonElement;
    this.tabAchievementsEl = this.req('tab-achievements') as HTMLButtonElement;
    this.panelSummaryEl = this.req('tab-panel-summary');
    this.panelLeaderboardEl = this.req('tab-panel-leaderboard');
    this.panelMissionsEl = this.req('tab-panel-missions');
    this.panelAchievementsEl = this.req('tab-panel-achievements');
    this.btnCloseModalEl = this.req('btn-close-modal') as HTMLButtonElement;
    this.sbSubRunsEl = this.req('sb-sub-runs') as HTMLButtonElement;
    this.sbSubCareerEl = this.req('sb-sub-career') as HTMLButtonElement;
    this.sbSubPvpEl = this.req('sb-sub-pvp') as HTMLButtonElement;
    this.missionsProgressLabelEl = this.req('missions-progress-label');
    this.missionsListEl = this.req('missions-list');
    this.achievementsProgressLabelEl = this.req('achievements-progress-label');
    this.achievementsListEl = this.req('achievements-list');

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

    const nameplateLayer = this.req('pvp-nameplate-layer');
    for (let i = 0; i < PVP_NAMEPLATE_POOL_SIZE; i++) {
      const root = document.createElement('div');
      root.className = 'pvp-nameplate';
      root.style.opacity = '0';

      const top = document.createElement('div');
      top.className = 'pvp-np-top';
      const dotEl = document.createElement('span');
      dotEl.className = 'pvp-np-dot';
      const nameEl = document.createElement('span');
      nameEl.className = 'pvp-np-name';
      top.append(dotEl, nameEl);

      const hpRow = document.createElement('div');
      hpRow.className = 'pvp-np-hp-row';
      const track = document.createElement('div');
      track.className = 'pvp-np-hp-track';
      const hpFillEl = document.createElement('div');
      hpFillEl.className = 'pvp-np-hp-fill';
      hpFillEl.style.width = '100%';
      track.appendChild(hpFillEl);
      const hpValEl = document.createElement('span');
      hpValEl.className = 'pvp-np-hp-val';
      hpValEl.textContent = '100';
      hpRow.append(track, hpValEl);

      root.append(top, hpRow);
      nameplateLayer.appendChild(root);

      this.nameplateSlots.push({
        root,
        dotEl,
        nameEl,
        hpFillEl,
        hpValEl,
        lastHandle: '',
        lastSlot: -1,
        lastHp: -1,
      });
    }

    const initialHandle = this.api.getHandle();
    this.handleInputEl.value = initialHandle;
    this.pvpHandleInputEl.value = initialHandle;
    this.updateCareerDisplay(this.api.getCachedProfile());
    this.syncMuteButton(initialMuted);
    this.syncMusicButton(initialMusicMuted);

    const bindBtn = (el: HTMLElement, fn: () => void) => {
      el.addEventListener('pointerdown', (e) => {
        e.stopPropagation();
      });
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        el.blur();
        fn();
      });
    };

    bindBtn(this.btnModeEl, callbacks.onToggleMode);
    bindBtn(this.btnNewCityEl, callbacks.onNewCity);
    bindBtn(this.btnLeaderboardEl, () => {
      this.openModal('leaderboard', this.callbacks.getLatestSim());
    });
    bindBtn(this.btnMissionsEl, () => {
      this.openModal('missions', this.callbacks.getLatestSim());
    });
    bindBtn(this.btnMusicEl, () => {
      this.syncMusicButton(callbacks.onToggleMusic());
    });
    bindBtn(this.btnMuteEl, () => {
      this.syncMuteButton(callbacks.onToggleMute());
    });

    bindBtn(this.tabSummaryEl, () => this.switchTab('summary'));
    bindBtn(this.tabLeaderboardEl, () => {
      this.switchTab('leaderboard');
      void this.refreshLeaderboard();
    });
    bindBtn(this.tabMissionsEl, () => {
      this.switchTab('missions');
      this.renderMissions();
    });
    bindBtn(this.tabAchievementsEl, () => {
      this.switchTab('achievements');
      this.renderAchievements();
    });
    bindBtn(this.sbSubRunsEl, () => this.switchScoreboardSub('runs'));
    bindBtn(this.sbSubCareerEl, () => this.switchScoreboardSub('career'));
    bindBtn(this.sbSubPvpEl, () => this.switchScoreboardSub('pvp'));
    bindBtn(this.btnCloseModalEl, () => {
      const latestSim = this.callbacks.getLatestSim();
      this.closeModal();
      if (latestSim.state.runFinished) {
        this.callbacks.onSwitchToSandbox();
      }
    });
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

    // --- PvP Modal & Roster Bindings ---
    bindBtn(this.btnPvpEl, () => {
      if (this.pvpModalOpen) {
        this.closePvpModal();
      } else {
        this.openPvpModal('quick');
      }
    });
    bindBtn(this.btnClosePvpEl, () => this.closePvpModal());
    bindBtn(this.pvpTabQuickEl, () => this.switchPvpTab('quick'));
    bindBtn(this.pvpTabLobbiesEl, () => {
      this.switchPvpTab('lobbies');
      void this.refreshPvpLobbies();
    });
    bindBtn(this.pvpTabPrivateEl, () => this.switchPvpTab('private'));

    bindBtn(this.btnPvpSaveHandleEl, () => {
      this.syncHandleFromInput(this.pvpHandleInputEl.value);
    });
    this.pvpHandleInputEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this.syncHandleFromInput(this.pvpHandleInputEl.value);
      }
    });

    bindBtn(this.btnPvpQuickStartEl, () => {
      this.syncHandleFromInput(this.pvpHandleInputEl.value);
      this.quickSearchGen += 1;
      const myGen = this.quickSearchGen;
      this.quickSearchCancelled = false;
      this.btnPvpQuickStartEl.disabled = true;
      this.btnPvpQuickCancelEl.classList.remove('hidden');
      this.btnPvpQuickCloseEl.classList.remove('hidden');

      void this.callbacks
        .onPvpQuickMatch(
          (title, sub) => {
            if (myGen !== this.quickSearchGen) return;
            this.pvpQuickStatusTitleEl.textContent = title;
            this.pvpQuickStatusSubEl.textContent = sub;
          },
          () => this.quickSearchCancelled || myGen !== this.quickSearchGen
        )
        .finally(() => {
          if (myGen === this.quickSearchGen) {
            this.btnPvpQuickStartEl.disabled = false;
          }
        });
    });

    bindBtn(this.btnPvpQuickCloseEl, () => {
      this.closePvpModal();
    });

    bindBtn(this.btnPvpQuickCancelEl, () => {
      this.quickSearchCancelled = true;
      this.quickSearchGen += 1;
      this.btnPvpQuickStartEl.disabled = false;
      this.btnPvpQuickCancelEl.classList.add('hidden');
      this.btnPvpQuickCloseEl.classList.add('hidden');
      this.pvpQuickStatusTitleEl.textContent = 'SEARCH STOPPED';
      this.pvpQuickStatusSubEl.textContent = 'Ready whenever you want to enter a 2–4P brawl.';
      void this.callbacks.onPvpLeave();
    });

    bindBtn(this.btnPvpRefreshLobbiesEl, () => {
      void this.refreshPvpLobbies();
    });

    bindBtn(this.btnPvpCreateRoomEl, () => {
      this.syncHandleFromInput(this.pvpHandleInputEl.value);
      const roomName = this.pvpRoomNameInputEl.value.trim();
      const maxPlayers = Math.max(2, Math.min(4, Number(this.pvpMaxPlayersSelectEl.value) || 4));
      const targetKos = Number(this.pvpTargetKosSelectEl.value) || 5;
      this.btnPvpCreateRoomEl.disabled = true;
      this.pvpLobbyStatusEl.textContent = 'CREATING PUBLIC ARENA...';
      void this.callbacks
        .onPvpCreatePublicRoom(roomName, maxPlayers, targetKos)
        .then((code) => {
          this.currentRoomCode = code;
          this.pvpPrivateCodeEl.textContent = code;
          this.pvpLobbyStatusEl.textContent = `HOSTING ROOM ${code}`;
          this.closePvpModal();
          this.showStyleCallout(`HOSTING ${code} — SHARE CODE OR WAIT!`);
        })
        .catch(() => {
          this.pvpLobbyStatusEl.textContent = 'COULD NOT CREATE ROOM (RETRY)';
        })
        .finally(() => {
          this.btnPvpCreateRoomEl.disabled = false;
        });
    });

    bindBtn(this.btnPvpHostPrivateEl, () => {
      this.syncHandleFromInput(this.pvpHandleInputEl.value);
      this.btnPvpHostPrivateEl.disabled = true;
      this.pvpPrivateStatusEl.textContent = 'Creating private P2P room...';
      void this.callbacks
        .onPvpCreatePrivateRoom()
        .then((code) => {
          this.currentRoomCode = code;
          this.pvpPrivateCodeEl.textContent = code;
          this.pvpPrivateStatusEl.textContent = `Room ${code} is live! Share the code or invite link below.`;
          this.showStyleCallout(`PRIVATE ROOM ${code} READY!`);
        })
        .catch(() => {
          this.pvpPrivateStatusEl.textContent = 'Could not create private room. Check connection.';
        })
        .finally(() => {
          this.btnPvpHostPrivateEl.disabled = false;
        });
    });

    bindBtn(this.btnPvpShareLinkEl, () => {
      void this.shareRoomInvite();
    });

    bindBtn(this.btnPvpJoinCodeEl, () => {
      void this.joinRoomFromInput();
    });
    this.pvpJoinCodeInputEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        void this.joinRoomFromInput();
      }
    });

    bindBtn(this.btnPvpCopyCodeEl, () => {
      void this.copyText(this.currentRoomCode, 'ROOM CODE COPIED!');
    });

    bindBtn(this.btnPvpLeaveEl, () => {
      this.quickSearchCancelled = true;
      this.quickSearchGen += 1;
      void this.callbacks.onPvpLeave();
    });

    bindBtn(this.btnPvpRematchEl, () => {
      if (this.callbacks.isPvpHost()) {
        this.callbacks.onPvpRematch();
      }
    });

    bindBtn(this.btnPvpVictoryLeaveEl, () => {
      this.hidePvpVictory();
      void this.callbacks.onPvpLeave();
    });

    // Prevent clicks/taps inside roster card or modals from starting canvas camera drag
    this.pvpRosterCardEl.addEventListener('pointerdown', (e) => e.stopPropagation());
    this.pvpModalEl.addEventListener('pointerdown', (e) => e.stopPropagation());
    this.pvpVictoryCardEl.addEventListener('pointerdown', (e) => e.stopPropagation());
    this.accountModalEl.addEventListener('pointerdown', (e) => e.stopPropagation());

    // --- Account Modal Bindings ---
    bindBtn(this.btnAccountEl, () => {
      if (this.accountModalOpen) {
        this.closeAccountModal();
      } else {
        this.openAccountModal();
      }
    });
    bindBtn(this.btnCloseAccountEl, () => this.closeAccountModal());
    bindBtn(this.accTabLoginEl, () => this.switchAccountTab('login'));
    bindBtn(this.accTabRegisterEl, () => this.switchAccountTab('register'));

    this.accAuthFormEl.addEventListener('submit', (e) => {
      e.preventDefault();
      e.stopPropagation();
      void this.handleAccountSubmit();
    });

    bindBtn(this.btnAccSaveHandleEl, () => {
      void this.handleAccountSaveHandle();
    });
    this.accProfileHandleEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        void this.handleAccountSaveHandle();
      }
    });

    bindBtn(this.btnAccLogoutEl, () => {
      void this.handleAccountLogout();
    });

    bindBtn(this.btnWorldMapEl, () => this.openWorldMap());
    bindBtn(this.btnCloseWorldMapEl, () => this.closeWorldMap());
    this.radarCanvas.addEventListener('click', (e) => {
      e.stopPropagation();
      this.openWorldMap();
    });
    window.addEventListener('keydown', (e) => {
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      if (e.code === 'KeyM' && !e.repeat) {
        if (this.worldMapOpen) {
          this.closeWorldMap();
        } else if (!this.modalOpen && !this.pvpModalOpen && !this.accountModalOpen) {
          this.openWorldMap();
        }
      } else if (e.code === 'Escape' && this.worldMapOpen) {
        this.closeWorldMap();
      }
    });

    this.syncAccountUi();
    this.refreshProgressUi();
  }

  private openWorldMap(): void {
    const sim = this.callbacks.getLatestSim();
    this.worldMapOpen = true;
    this.worldMapModalEl.classList.add('visible');
    this.notifyModalState();
    this.renderWorldMap(sim);
  }

  private closeWorldMap(): void {
    this.worldMapOpen = false;
    this.worldMapModalEl.classList.remove('visible');
    this.notifyModalState();
  }

  private renderWorldMap(sim: Simulation): void {
    const p = sim.state.player;
    const curDistrict = getDistrictAtWorldPos(p.pos[0], p.pos[2]);
    const radius = sim.worldBlockRadius;
    const gridDim = radius * 2 + 1;
    const meters = gridDim * BLOCK_PITCH;
    this.worldMapSubtitleEl.textContent = sim.largeWorld
      ? `${meters}m × ${meters}m · 5 DISTRICTS · CLICK A DISTRICT TO FAST-TRAVEL`
      : `${meters}m × ${meters}m COMPACT ARENA (SWITCH TO FREE ROAM FOR FULL MEGACITY)`;

    // Draw 2D Megacity District Map
    const ctx = this.worldMapCtx;
    if (ctx) {
      const size = 240;
      const pad = 10;
      const cellPx = (size - pad * 2) / gridDim;
      ctx.clearRect(0, 0, size, size);

      for (let gx = -radius; gx <= radius; gx++) {
        for (let gz = -radius; gz <= radius; gz++) {
          const d = getDistrictForBlock(gx, gz);
          const x = pad + (gx + radius) * cellPx;
          const y = pad + (gz + radius) * cellPx;
          const key = `${gx},${gz}`;
          const destroyed = sim.persistedDestroyed.get(key)?.size ?? 0;

          ctx.fillStyle = d.cssColor;
          ctx.globalAlpha = destroyed > 20 ? 0.25 : 0.62;
          ctx.fillRect(x + 0.8, y + 0.8, Math.max(2, cellPx - 1.6), Math.max(2, cellPx - 1.6));
        }
      }
      ctx.globalAlpha = 1;

      // Active 5x5 high-detail destructible window outline
      const ax = pad + (sim.city.minGx + radius) * cellPx;
      const ay = pad + (sim.city.minGz + radius) * cellPx;
      const aw = (sim.city.maxGx - sim.city.minGx + 1) * cellPx;
      const ah = (sim.city.maxGz - sim.city.minGz + 1) * cellPx;
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.6;
      ctx.strokeRect(ax, ay, aw, ah);

      // Remote Shard / PvP Heroes on World Map
      for (let i = 0; i < sim.remotePlayers.length; i++) {
        const rp = sim.remotePlayers[i];
        if (rp.hp <= 0 || rp.koRespawnTimer > 0) continue;
        const rGx = Math.max(-radius, Math.min(radius, worldToBlockCoord(rp.pos[0])));
        const rGz = Math.max(-radius, Math.min(radius, worldToBlockCoord(rp.pos[2])));
        const rx = pad + (rGx + radius + 0.5) * cellPx;
        const ry = pad + (rGz + radius + 0.5) * cellPx;
        ctx.fillStyle = getHeroPalette(rp.colorSlot).cssColor;
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(rx, ry, 4.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }

      // Hero dot
      const hGx = Math.max(-radius, Math.min(radius, worldToBlockCoord(p.pos[0])));
      const hGz = Math.max(-radius, Math.min(radius, worldToBlockCoord(p.pos[2])));
      const hx = pad + (hGx + radius + 0.5) * cellPx;
      const hy = pad + (hGz + radius + 0.5) * cellPx;
      ctx.fillStyle = '#facc15';
      ctx.strokeStyle = '#0f172a';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(hx, hy, 5.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    // Populate District Fast-Travel cards
    this.worldMapListEl.textContent = '';
    for (let i = 0; i < DISTRICT_LIST.length; i++) {
      const d = DISTRICT_LIST[i];
      const isHere = d.id === curDistrict.id;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `wmap-district-btn${isHere ? ' is-here' : ''}`;

      const info = document.createElement('div');
      info.className = 'wmap-d-info';
      const name = document.createElement('div');
      name.className = 'wmap-d-name';
      const dot = document.createElement('span');
      dot.className = 'hud-district-dot';
      dot.style.background = d.cssColor;
      dot.style.color = d.cssColor;
      const label = document.createElement('span');
      label.textContent = d.name;
      name.append(dot, label);
      const tag = document.createElement('div');
      tag.className = 'wmap-d-tag';
      tag.textContent = d.tagline;
      info.append(name, tag);

      const warp = document.createElement('span');
      warp.className = 'wmap-warp-pill';
      warp.textContent = isHere ? 'HERE' : 'WARP';

      btn.append(info, warp);
      btn.addEventListener('pointerdown', (e) => e.stopPropagation());
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        btn.blur();
        if (!sim.largeWorld && d.id !== 'sky_plaza') {
          this.showStyleCallout('SWITCH TO FREE ROAM FOR FULL MEGACITY!');
          this.closeWorldMap();
          return;
        }
        sim.warpToDistrict(d.id);
        this.closeWorldMap();
        this.showStyleCallout(`WARPED TO ${d.name}!`);
      });
      this.worldMapListEl.appendChild(btn);
    }
  }

  private notifyModalState(): void {
    this.callbacks.onModalVisibilityChange(
      this.modalOpen ||
        this.pvpModalOpen ||
        this.pvpVictoryOpen ||
        this.accountModalOpen ||
        this.worldMapOpen
    );
  }

  private switchAccountTab(mode: 'login' | 'register'): void {
    this.accountAuthMode = mode;
    const isLogin = mode === 'login';
    this.accTabLoginEl.classList.toggle('active', isLogin);
    this.accTabRegisterEl.classList.toggle('active', !isLogin);
    this.accHandleWrapEl.classList.toggle('hidden', isLogin);
    this.accPasswordEl.autocomplete = isLogin ? 'current-password' : 'new-password';
    this.btnAccSubmitEl.textContent = isLogin ? 'LOG IN' : 'CREATE ACCOUNT';
    if (!isLogin && !this.accRegisterHandleEl.value.trim()) {
      this.accRegisterHandleEl.value = this.api.getHandle();
    }
    this.setAccountStatus(
      isLogin
        ? 'Sign in with your username and password to restore your progress.'
        : 'Create a free account — your current guest XP and scores will carry over!',
      'neutral'
    );
  }

  private setAccountStatus(text: string, tone: 'neutral' | 'error' | 'ok'): void {
    this.accStatusMsgEl.textContent = text;
    this.accStatusMsgEl.classList.toggle('is-error', tone === 'error');
    this.accStatusMsgEl.classList.toggle('is-ok', tone === 'ok');
  }

  private syncAccountUi(): void {
    const user = this.api.getAuthUser();
    const signedIn = user !== null;
    this.btnAccountEl.classList.toggle('signed-in', signedIn);
    this.btnAccountEl.textContent = signedIn ? `@${user.username}` : 'SIGN IN';

    this.accountTabsEl.classList.toggle('hidden', signedIn);
    this.accountModalTitleEl.classList.toggle('hidden', !signedIn);
    this.accViewGuestEl.classList.toggle('hidden', signedIn);
    this.accViewSignedInEl.classList.toggle('hidden', !signedIn);

    if (signedIn && user) {
      this.accSignedUsernameEl.textContent = `@${user.username}`;
      this.accProfileHandleEl.value = this.api.getHandle();
    }
    this.updateCareerDisplay(this.api.getCachedProfile());
  }

  openAccountModal(): void {
    if (this.modalOpen) {
      this.modalOpen = false;
      this.modalEl.classList.remove('visible');
    }
    if (this.pvpModalOpen) {
      this.closePvpModal();
    }
    this.accountModalOpen = true;
    this.syncAccountUi();
    if (!this.api.isSignedIn()) {
      this.switchAccountTab(this.accountAuthMode);
    }
    this.accountModalEl.classList.add('visible');
    this.notifyModalState();
  }

  closeAccountModal(): void {
    if (!this.accountModalOpen) return;
    this.accountModalOpen = false;
    this.accountModalEl.classList.remove('visible');
    this.accPasswordEl.value = '';
    this.notifyModalState();
  }

  private async handleAccountSubmit(): Promise<void> {
    const username = this.accUsernameEl.value.trim();
    const password = this.accPasswordEl.value;
    if (username.length < 3) {
      this.setAccountStatus('Username must be at least 3 characters.', 'error');
      return;
    }
    if (password.length < 6) {
      this.setAccountStatus('Password must be at least 6 characters.', 'error');
      return;
    }

    this.btnAccSubmitEl.disabled = true;
    this.setAccountStatus(
      this.accountAuthMode === 'login' ? 'Signing in...' : 'Creating account...',
      'neutral'
    );

    try {
      const res =
        this.accountAuthMode === 'login'
          ? await this.api.loginAccount(username, password)
          : await this.api.registerAccount(
              username,
              password,
              this.accRegisterHandleEl.value.trim()
            );

      if (!res.ok) {
        this.setAccountStatus(res.error || 'Authentication failed.', 'error');
        return;
      }

      this.accPasswordEl.value = '';
      await this.api.loadProgress(this.accountAuthMode === 'login');
      const resolvedHandle = this.api.getHandle();
      this.handleInputEl.value = resolvedHandle;
      this.pvpHandleInputEl.value = resolvedHandle;
      this.callbacks.onHandleChanged(resolvedHandle);
      this.callbacks.onAccountProfileSynced(this.api.getCachedProfile(), false);
      this.syncAccountUi();
      this.refreshProgressUi();
      this.closeAccountModal();
      this.showStyleCallout(`WELCOME, @${res.user?.username.toUpperCase()}!`);
    } finally {
      this.btnAccSubmitEl.disabled = false;
    }
  }

  private async handleAccountSaveHandle(): Promise<void> {
    this.btnAccSaveHandleEl.disabled = true;
    try {
      const res = await this.api.saveAccountHandle(this.accProfileHandleEl.value);
      this.handleInputEl.value = res.handle;
      this.pvpHandleInputEl.value = res.handle;
      this.accProfileHandleEl.value = res.handle;
      this.callbacks.onHandleChanged(res.handle);
      this.updateCareerDisplay(res.profile);
      this.accProfileStatusEl.textContent = res.ok
        ? `Callsign updated to ${res.handle}.`
        : res.error || 'Could not update callsign.';
      this.accProfileStatusEl.classList.toggle('is-ok', res.ok);
      this.accProfileStatusEl.classList.toggle('is-error', !res.ok);
    } finally {
      this.btnAccSaveHandleEl.disabled = false;
    }
  }

  private async handleAccountLogout(): Promise<void> {
    this.btnAccLogoutEl.disabled = true;
    try {
      const { profile } = await this.api.logoutAccount();
      this.handleInputEl.value = profile.handle;
      this.pvpHandleInputEl.value = profile.handle;
      this.callbacks.onHandleChanged(profile.handle);
      this.callbacks.onAccountProfileSynced(profile, true);
      this.syncAccountUi();
      this.refreshProgressUi();
      this.closeAccountModal();
      this.showStyleCallout('SIGNED OUT (GUEST MODE)');
    } finally {
      this.btnAccLogoutEl.disabled = false;
    }
  }

  private syncHandleFromInput(rawValue: string): string {
    const nextHandle = this.api.setHandle(rawValue);
    this.handleInputEl.value = nextHandle;
    this.pvpHandleInputEl.value = nextHandle;
    this.accProfileHandleEl.value = nextHandle;
    this.callbacks.onHandleChanged(nextHandle);
    if (this.api.isSignedIn()) {
      void this.api.saveAccountHandle(nextHandle);
    }
    return nextHandle;
  }

  private async copyText(text: string, toast: string): Promise<void> {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      this.showStyleCallout(toast);
    } catch {
      this.showStyleCallout(text);
    }
  }

  private async shareRoomInvite(): Promise<void> {
    const code = this.currentRoomCode || this.pvpPrivateCodeEl.textContent?.trim() || '';
    if (!code || code === '-----') {
      this.pvpPrivateStatusEl.textContent = 'Create a private room first to generate an invite link.';
      return;
    }
    const url = `${window.location.origin}${window.location.pathname}?room=${encodeURIComponent(code)}`;
    if (navigator.share) {
      try {
        await navigator.share({
          title: 'DESTRUCTINATE PvP',
          text: `Join my 2–4 player Destructinate superhero brawl (Room ${code})!`,
          url,
        });
        return;
      } catch {
        // Fallback to clipboard
      }
    }
    await this.copyText(url, `INVITE LINK COPIED (${code})`);
  }

  private async joinRoomFromInput(): Promise<void> {
    const code = this.pvpJoinCodeInputEl.value.trim();
    if (code.length < 3) {
      this.pvpPrivateStatusEl.textContent = 'Enter a valid room code (at least 3 letters/digits).';
      return;
    }
    this.syncHandleFromInput(this.pvpHandleInputEl.value);
    this.btnPvpJoinCodeEl.disabled = true;
    this.pvpPrivateStatusEl.textContent = `Connecting to ${code.toUpperCase()}...`;
    try {
      const ok = await this.callbacks.onPvpJoinCode(code);
      if (ok) {
        this.pvpPrivateStatusEl.textContent = `Connected! Entering room ${code.toUpperCase()}...`;
      } else {
        this.pvpPrivateStatusEl.textContent = 'Could not reach that room. Verify the code and host status.';
      }
    } finally {
      this.btnPvpJoinCodeEl.disabled = false;
    }
  }

  private switchPvpTab(tab: 'quick' | 'lobbies' | 'private'): void {
    const isQuick = tab === 'quick';
    const isLobbies = tab === 'lobbies';
    const isPrivate = tab === 'private';

    this.pvpTabQuickEl.classList.toggle('active', isQuick);
    this.pvpTabLobbiesEl.classList.toggle('active', isLobbies);
    this.pvpTabPrivateEl.classList.toggle('active', isPrivate);
    this.pvpPanelQuickEl.classList.toggle('active', isQuick);
    this.pvpPanelLobbiesEl.classList.toggle('active', isLobbies);
    this.pvpPanelPrivateEl.classList.toggle('active', isPrivate);
  }

  openPvpModal(tab: 'quick' | 'lobbies' | 'private' = 'quick'): void {
    if (this.modalOpen) {
      this.modalOpen = false;
      this.modalEl.classList.remove('visible');
    }
    if (this.accountModalOpen) {
      this.closeAccountModal();
    }
    this.pvpModalOpen = true;
    this.pvpModalEl.classList.add('visible');
    this.pvpHandleInputEl.value = this.api.getHandle();
    this.switchPvpTab(tab);
    this.notifyModalState();
    void this.refreshPvpLobbies();
    if (!this.lobbyUnsubscribe) {
      this.lobbyUnsubscribe = this.callbacks.onPvpSubscribeLobbies((rooms) => {
        if (this.pvpModalOpen) {
          this.renderPvpLobbyList(rooms);
        }
      });
    }
  }

  closePvpModal(): void {
    this.pvpModalOpen = false;
    this.pvpModalEl.classList.remove('visible');
    if (this.lobbyUnsubscribe) {
      this.lobbyUnsubscribe();
      this.lobbyUnsubscribe = null;
    }
    this.notifyModalState();
  }

  private async refreshPvpLobbies(): Promise<void> {
    this.pvpLobbyStatusEl.textContent = 'SCANNING ARENAS...';
    const snap = await this.callbacks.onPvpFetchLobbies();
    this.updatePvpPresence(snap);
  }

  private renderPvpLobbyList(rooms: readonly PvpLobbyRoom[]): void {
    this.pvpLobbyListEl.replaceChildren();
    if (rooms.length === 0) {
      this.pvpLobbyStatusEl.textContent = 'NO OPEN ARENAS YET';
      const empty = document.createElement('div');
      empty.className = 'lb-empty';
      empty.textContent = 'No public rooms active right now. Host one below or hit Quick Match!';
      this.pvpLobbyListEl.appendChild(empty);
      return;
    }

    this.pvpLobbyStatusEl.textContent = `${rooms.length} ACTIVE ${rooms.length === 1 ? 'ARENA' : 'ARENAS'}`;
    for (let i = 0; i < rooms.length; i++) {
      const r = rooms[i];
      const row = document.createElement('div');
      row.className = 'pvp-lobby-row';

      const info = document.createElement('div');
      info.className = 'lb-hero';
      const name = document.createElement('div');
      name.className = 'lb-name';
      name.textContent = r.roomName;
      const meta = document.createElement('div');
      meta.className = 'lb-meta';
      meta.textContent = `${r.hostName} · ${r.playerCount}/${r.maxPlayers} HEROES · FIRST TO ${r.targetKos} KOs`;
      info.append(name, meta);

      const joinBtn = document.createElement('button');
      joinBtn.type = 'button';
      joinBtn.className = 'pvp-lobby-join-btn';
      const isFull = r.status === 'full' || r.playerCount >= r.maxPlayers;
      joinBtn.disabled = isFull;
      joinBtn.textContent = isFull ? 'FULL' : 'JOIN';
      joinBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
      joinBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.syncHandleFromInput(this.pvpHandleInputEl.value);
        joinBtn.disabled = true;
        joinBtn.textContent = '...';
        void this.callbacks.onPvpJoinCode(r.roomId).then((ok) => {
          if (!ok) {
            joinBtn.disabled = false;
            joinBtn.textContent = 'RETRY';
          }
        });
      });

      row.append(info, joinBtn);
      this.pvpLobbyListEl.appendChild(row);
    }
  }

  updatePvpPresence(snapshot: PvpLobbySnapshot): void {
    this.pvpOnlineBadgeEl.textContent = `${Math.max(1, snapshot.onlineCount)} ONLINE`;
    if (this.pvpModalOpen) {
      this.renderPvpLobbyList(snapshot.rooms);
    }
  }

  updatePvpStatus(
    status: 'searching' | 'hosting' | 'connected' | 'disconnected',
    detail?: string
  ): void {
    const active = status === 'hosting' || status === 'connected';
    this.btnPvpEl.classList.toggle('in-match', active);

    if (status === 'disconnected') {
      this.btnPvpEl.textContent = 'PVP 2-4P';
      this.currentRoomCode = '';
      this.pvpPrivateCodeEl.textContent = '-----';
      this.pvpRosterCardEl.classList.remove('visible');
      this.hidePvpVictory();
      this.btnPvpQuickStartEl.disabled = false;
      this.btnPvpQuickCancelEl.classList.add('hidden');
      this.btnPvpQuickCloseEl.classList.add('hidden');
      this.pvpQuickStatusTitleEl.textContent = detail || 'LEFT PVP ARENA';
      this.pvpQuickStatusSubEl.textContent = 'Tap Find / Host to jump back into a 2–4P battle.';
    } else if (status === 'searching') {
      this.btnPvpEl.textContent = 'PVP...';
      this.btnPvpQuickCancelEl.classList.remove('hidden');
    } else if (status === 'hosting') {
      this.btnPvpEl.textContent = 'PVP LIVE';
      this.btnPvpQuickCloseEl.classList.remove('hidden');
      this.btnPvpQuickCancelEl.classList.remove('hidden');
      if (detail) {
        this.pvpQuickStatusTitleEl.textContent = detail;
      }
    } else if (status === 'connected') {
      this.btnPvpEl.textContent = 'PVP LIVE';
      this.btnPvpQuickCancelEl.classList.add('hidden');
      this.btnPvpQuickCloseEl.classList.add('hidden');
      this.btnPvpQuickStartEl.disabled = false;
      if (detail) {
        this.pvpQuickStatusTitleEl.textContent = detail;
      }
    }
  }

  updatePvpRoster(
    roster: readonly PvpRosterPlayer[],
    roomCode: string,
    targetKos: number,
    maxPlayers: number,
    localPeerId: string,
    pingMs: number
  ): void {
    this.currentRoomCode = roomCode;
    if (roomCode) {
      this.pvpPrivateCodeEl.textContent = roomCode;
      this.pvpRoomBadgeEl.textContent = `ROOM ${roomCode}`;
    }
    this.pvpGoalLineEl.textContent = `FIRST TO ${targetKos} KOs · ${roster.length}/${maxPlayers} HEROES`;
    this.pvpPingBadgeEl.textContent = pingMs > 0 ? `${pingMs}ms` : 'HOST';
    this.pvpRosterCardEl.classList.toggle('visible', this.callbacks.isPvpInMatch());

    this.pvpRosterRowsEl.replaceChildren();
    const sorted = [...roster].sort((a, b) => b.kos - a.kos || a.colorSlot - b.colorSlot);
    for (let i = 0; i < sorted.length; i++) {
      const entry = sorted[i];
      const pal = getHeroPalette(entry.colorSlot);
      const row = document.createElement('div');
      row.className = entry.peerId === localPeerId ? 'pvp-roster-row is-me' : 'pvp-roster-row';

      const dot = document.createElement('span');
      dot.className = 'pvp-r-dot';
      dot.style.background = pal.cssColor;

      const mid = document.createElement('div');
      mid.className = 'pvp-r-mid';
      const name = document.createElement('div');
      name.className = 'pvp-r-name';
      name.textContent = entry.peerId === localPeerId ? `${entry.handle} (YOU)` : entry.handle;
      const track = document.createElement('div');
      track.className = 'pvp-r-hp-track';
      const fill = document.createElement('div');
      fill.className = 'pvp-r-hp-fill';
      fill.style.background = pal.cssColor;
      fill.style.width = `${Math.max(0, Math.min(100, Math.round((entry.hp / Math.max(1, entry.maxHp)) * 100)))}%`;
      track.appendChild(fill);
      mid.append(name, track);

      const ko = document.createElement('div');
      ko.className = 'pvp-r-ko';
      ko.textContent = `${entry.kos} KO`;

      row.append(dot, mid, ko);
      this.pvpRosterRowsEl.appendChild(row);
    }
  }

  updatePvpPing(pingMs: number): void {
    this.pvpPingBadgeEl.textContent = pingMs > 0 ? `${pingMs}ms` : 'P2P';
  }

  showPvpVictory(
    winnerName: string,
    winnerSlot: number,
    roster: readonly PvpRosterPlayer[],
    isHost: boolean
  ): void {
    this.pvpVictoryOpen = true;
    const pal = getHeroPalette(winnerSlot);
    this.pvpVictoryKickerEl.textContent = 'PVP ARENA CHAMPION';
    this.pvpVictoryWinnerEl.textContent = `${winnerName} WINS!`;
    this.pvpVictoryWinnerEl.style.color = pal.cssColor;

    this.pvpVictoryBoardEl.replaceChildren();
    const sorted = [...roster].sort((a, b) => b.kos - a.kos || a.deaths - b.deaths);
    for (let i = 0; i < sorted.length; i++) {
      const entry = sorted[i];
      const epal = getHeroPalette(entry.colorSlot);
      const row = document.createElement('div');
      row.className = i === 0 ? 'pvp-v-row is-winner' : 'pvp-v-row';

      const rank = document.createElement('span');
      rank.textContent = `#${i + 1}`;
      const dot = document.createElement('span');
      dot.className = 'pvp-r-dot';
      dot.style.background = epal.cssColor;
      const name = document.createElement('span');
      name.textContent = entry.handle;
      const stats = document.createElement('span');
      stats.textContent = `${entry.kos} KO · ${entry.deaths} D`;
      stats.style.color = '#fde047';

      row.append(rank, dot, name, stats);
      this.pvpVictoryBoardEl.appendChild(row);
    }

    this.btnPvpRematchEl.disabled = !isHost;
    this.btnPvpRematchEl.textContent = isHost
      ? 'REMATCH IN NEW CITY'
      : 'WAITING FOR HOST REMATCH...';
    this.pvpVictoryCardEl.classList.add('visible');
    this.notifyModalState();
  }

  hidePvpVictory(): void {
    if (!this.pvpVictoryOpen) return;
    this.pvpVictoryOpen = false;
    this.pvpVictoryCardEl.classList.remove('visible');
    this.notifyModalState();
  }

  showPublicToast(text: string): void {
    this.showStyleCallout(text);
  }

  triggerDamageFlash(): void {
    this.damageFlashTimer = 0.32;
    this.damageFlashEl.classList.add('active');
  }

  spawnCombatPopup(
    text: string,
    wx: number,
    wy: number,
    wz: number,
    variant: 'damage' | 'gold' | 'cyan' | 'collapse' = 'damage'
  ): void {
    this.spawnPopup(text, wx, wy, wz, variant);
  }

  private req(id: string): HTMLElement {
    const el = document.getElementById(id);
    if (!el) {
      throw new Error(`Missing HUD element #${id}`);
    }
    return el;
  }

  private syncMuteButton(muted: boolean): void {
    this.btnMuteEl.textContent = muted ? 'SFX OFF' : 'SFX';
    this.btnMuteEl.classList.toggle('is-muted', muted);
  }

  private syncMusicButton(muted: boolean): void {
    this.btnMusicEl.textContent = muted ? 'MUS OFF' : 'MUSIC';
    this.btnMusicEl.classList.toggle('is-muted', muted);
  }

  private updateCareerDisplay(profile: PlayerProfile): void {
    const summary = `CAREER ${getCareerTitle(profile.level)} (LV.${profile.level}) · ${profile.total_xp.toLocaleString()} XP · BEST ${profile.best_score.toLocaleString()}`;
    this.rankTitleEl.textContent = getCareerTitle(profile.level);
    this.careerStatsEl.textContent = summary;
    this.accCareerStripEl.textContent = summary;
  }

  async refreshCareerProfile(): Promise<void> {
    const { profile, authenticated } = await this.api.loadAuthSession();
    await this.api.loadProgress(authenticated);
    const resolved = profile.handle || this.api.getHandle();
    this.handleInputEl.value = resolved;
    this.pvpHandleInputEl.value = resolved;
    this.accProfileHandleEl.value = resolved;
    this.callbacks.onAccountProfileSynced(this.api.getCachedProfile(), false);
    this.syncAccountUi();
    this.refreshProgressUi();
  }

  refreshProgressUi(): void {
    this.updateCareerDisplay(this.api.getCachedProfile());
    const prog = this.api.getProgress();
    const mDone = prog.completedMissions.length;
    const aDone = prog.unlockedAchievements.length;
    this.btnMissionsEl.textContent = `MISSIONS ${mDone}/${MISSIONS.length}`;
    this.missionsProgressLabelEl.textContent = `${mDone} / ${MISSIONS.length} MISSIONS COMPLETE`;
    this.achievementsProgressLabelEl.textContent = `${aDone} / ${ACHIEVEMENTS.length} ACHIEVEMENTS UNLOCKED`;
    if (this.modalOpen) {
      if (this.panelMissionsEl.classList.contains('active')) {
        this.renderMissions();
      } else if (this.panelAchievementsEl.classList.contains('active')) {
        this.renderAchievements();
      }
    }
  }

  private renderMissions(): void {
    const prog = this.api.getProgress();
    const doneSet = new Set(prog.completedMissions);
    this.missionsProgressLabelEl.textContent = `${doneSet.size} / ${MISSIONS.length} MISSIONS COMPLETE`;
    this.missionsListEl.replaceChildren();

    for (let i = 0; i < MISSIONS.length; i++) {
      const m = MISSIONS[i];
      const cur = Math.min(m.target, prog.stats[m.stat] || 0);
      const isDone = doneSet.has(m.id) || cur >= m.target;
      const pct = Math.max(0, Math.min(100, Math.round((cur / Math.max(1, m.target)) * 100)));

      const card = document.createElement('div');
      card.className = isDone ? 'prog-card is-done' : 'prog-card';

      const head = document.createElement('div');
      head.className = 'prog-head';
      const title = document.createElement('div');
      title.className = 'prog-title';
      title.textContent = `${m.order}. ${m.title}`;
      const badge = document.createElement('span');
      badge.className = 'prog-badge';
      badge.textContent = isDone ? 'COMPLETE' : `+${m.rewardXp} XP`;
      head.append(title, badge);

      const desc = document.createElement('div');
      desc.className = 'prog-desc';
      desc.textContent = m.description;

      const barRow = document.createElement('div');
      barRow.className = 'prog-bar-row';
      const track = document.createElement('div');
      track.className = 'prog-track';
      const fill = document.createElement('div');
      fill.className = 'prog-fill';
      fill.style.width = `${pct}%`;
      track.appendChild(fill);
      const count = document.createElement('span');
      count.className = 'prog-count';
      count.textContent = `${cur.toLocaleString()} / ${m.target.toLocaleString()}`;
      barRow.append(track, count);

      card.append(head, desc, barRow);
      this.missionsListEl.appendChild(card);
    }
  }

  private renderAchievements(): void {
    const prog = this.api.getProgress();
    const doneSet = new Set(prog.unlockedAchievements);
    this.achievementsProgressLabelEl.textContent = `${doneSet.size} / ${ACHIEVEMENTS.length} ACHIEVEMENTS UNLOCKED`;
    this.achievementsListEl.replaceChildren();

    for (let i = 0; i < ACHIEVEMENTS.length; i++) {
      const a = ACHIEVEMENTS[i];
      const cur = Math.min(a.target, prog.stats[a.stat] || 0);
      const isDone = doneSet.has(a.id) || cur >= a.target;
      const pct = Math.max(0, Math.min(100, Math.round((cur / Math.max(1, a.target)) * 100)));

      const card = document.createElement('div');
      card.className = isDone ? 'prog-card is-ach is-done' : 'prog-card is-ach';

      const head = document.createElement('div');
      head.className = 'prog-head';
      const title = document.createElement('div');
      title.className = 'prog-title';
      title.textContent = `${a.icon} ${a.title}`;
      const badge = document.createElement('span');
      badge.className = 'prog-badge';
      badge.textContent = isDone ? 'UNLOCKED' : `${a.category.toUpperCase()} · +${a.rewardXp} XP`;
      head.append(title, badge);

      const desc = document.createElement('div');
      desc.className = 'prog-desc';
      desc.textContent = a.description;

      const barRow = document.createElement('div');
      barRow.className = 'prog-bar-row';
      const track = document.createElement('div');
      track.className = 'prog-track';
      const fill = document.createElement('div');
      fill.className = 'prog-fill';
      fill.style.width = `${pct}%`;
      track.appendChild(fill);
      const count = document.createElement('span');
      count.className = 'prog-count';
      count.textContent = `${cur.toLocaleString()} / ${a.target.toLocaleString()}`;
      barRow.append(track, count);

      card.append(head, desc, barRow);
      this.achievementsListEl.appendChild(card);
    }
  }

  private showStyleCallout(text: string): void {
    this.styleCalloutEl.textContent = text;
    this.styleCalloutEl.classList.add('visible');
    this.styleCalloutTimer = 1.65;
  }

  private switchTab(tab: 'summary' | 'leaderboard' | 'missions' | 'achievements'): void {
    this.tabSummaryEl.classList.toggle('active', tab === 'summary');
    this.tabLeaderboardEl.classList.toggle('active', tab === 'leaderboard');
    this.tabMissionsEl.classList.toggle('active', tab === 'missions');
    this.tabAchievementsEl.classList.toggle('active', tab === 'achievements');
    this.panelSummaryEl.classList.toggle('active', tab === 'summary');
    this.panelLeaderboardEl.classList.toggle('active', tab === 'leaderboard');
    this.panelMissionsEl.classList.toggle('active', tab === 'missions');
    this.panelAchievementsEl.classList.toggle('active', tab === 'achievements');
  }

  private switchScoreboardSub(sub: 'runs' | 'career' | 'pvp'): void {
    this.activeScoreboardSub = sub;
    this.sbSubRunsEl.classList.toggle('active', sub === 'runs');
    this.sbSubCareerEl.classList.toggle('active', sub === 'career');
    this.sbSubPvpEl.classList.toggle('active', sub === 'pvp');
    this.renderScoreboardCurrentSub();
  }

  private openModal(
    tab: 'summary' | 'leaderboard' | 'missions' | 'achievements',
    sim: Simulation
  ): void {
    if (this.pvpModalOpen) {
      this.closePvpModal();
    }
    if (this.accountModalOpen) {
      this.closeAccountModal();
    }
    this.modalOpen = true;
    this.modalEl.classList.add('visible');
    this.notifyModalState();
    this.populateSummaryStats(sim);
    this.switchTab(tab);
    if (tab === 'leaderboard') {
      void this.refreshLeaderboard();
    } else if (tab === 'missions') {
      this.renderMissions();
    } else if (tab === 'achievements') {
      this.renderAchievements();
    }
  }

  private closeModal(): void {
    this.modalOpen = false;
    this.modalEl.classList.remove('visible');
    this.notifyModalState();
  }

  private populateSummaryStats(sim: Simulation): void {
    const p = sim.state.player;
    const finished = sim.state.runFinished;

    this.btnCloseModalEl.classList.remove('hidden');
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
    const nextHandle = this.syncHandleFromInput(this.handleInputEl.value);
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
    this.lbStatusEl.textContent = 'LOADING SCOREBOARD...';
    const { scoreboard, offline } = await this.api.loadScoreboard();
    this.cachedScoreboard = scoreboard;
    this.scoreboardOffline = offline;
    this.renderScoreboardCurrentSub();
  }

  private renderScoreboardCurrentSub(): void {
    this.lbListEl.replaceChildren();
    if (this.scoreboardOffline) {
      this.lbStatusEl.textContent = 'OFFLINE (RUN WRANGLER DEV FOR D1)';
      const empty = document.createElement('div');
      empty.className = 'lb-empty';
      empty.textContent =
        'Scoreboard API unreachable in standalone mode. Deploy to Cloudflare Workers + D1.';
      this.lbListEl.appendChild(empty);
      return;
    }

    if (this.activeScoreboardSub === 'runs') {
      const entries = this.cachedScoreboard.topRuns;
      this.lbStatusEl.textContent = `TOP ${entries.length || 25} SINGLE-RUN SCORES`;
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
      return;
    }

    if (this.activeScoreboardSub === 'career') {
      const entries = this.cachedScoreboard.topCareer;
      this.lbStatusEl.textContent = `TOP ${entries.length || 25} CAREER LEGENDS`;
      if (entries.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'lb-empty';
        empty.textContent = 'No career profiles yet. Play a run or sign up to rank!';
        this.lbListEl.appendChild(empty);
        return;
      }
      for (let i = 0; i < entries.length; i++) {
        this.lbListEl.appendChild(this.createCareerRow(entries[i], i + 1));
      }
      return;
    }

    const pvpEntries = this.cachedScoreboard.topPvp;
    this.lbStatusEl.textContent = `TOP ${pvpEntries.length || 25} PVP CHAMPIONS`;
    if (pvpEntries.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'lb-empty';
      empty.textContent = 'No PvP KOs recorded yet. Jump into PVP 2-4P to claim #1!';
      this.lbListEl.appendChild(empty);
      return;
    }
    for (let i = 0; i < pvpEntries.length; i++) {
      this.lbListEl.appendChild(this.createPvpScoreRow(pvpEntries[i], i + 1));
    }
  }

  private createHeroNameEl(handle: string, username?: string | null): HTMLDivElement {
    const nameEl = document.createElement('div');
    nameEl.className = 'lb-name';
    nameEl.textContent = handle;
    if (username) {
      const badge = document.createElement('span');
      badge.className = 'lb-verified';
      badge.textContent = `@${username}`;
      nameEl.appendChild(badge);
    }
    return nameEl;
  }

  private createCareerRow(entry: ScoreboardCareerEntry, rank: number): HTMLDivElement {
    const row = document.createElement('div');
    row.className = entry.player_id === this.api.playerId ? 'lb-row is-me' : 'lb-row';

    const rankEl = document.createElement('div');
    rankEl.className = 'lb-rank';
    rankEl.textContent = `#${rank}`;

    const heroEl = document.createElement('div');
    heroEl.className = 'lb-hero';
    const nameEl = this.createHeroNameEl(entry.handle, entry.username);
    const metaEl = document.createElement('div');
    metaEl.className = 'lb-meta';
    metaEl.textContent = `LV.${entry.level} · ${entry.missions_completed}/10 M · ${entry.achievements_unlocked}/20 🏆`;
    heroEl.append(nameEl, metaEl);

    const scoreEl = document.createElement('div');
    scoreEl.className = 'lb-score';
    scoreEl.textContent = `${entry.total_xp.toLocaleString()} XP`;

    const bestEl = document.createElement('div');
    bestEl.className = 'lb-meta';
    bestEl.textContent = `BEST ${entry.best_score.toLocaleString()}`;

    row.append(rankEl, heroEl, scoreEl, bestEl);
    return row;
  }

  private createPvpScoreRow(entry: ScoreboardPvpEntry, rank: number): HTMLDivElement {
    const row = document.createElement('div');
    row.className = entry.player_id === this.api.playerId ? 'lb-row is-me' : 'lb-row';

    const rankEl = document.createElement('div');
    rankEl.className = 'lb-rank';
    rankEl.textContent = `#${rank}`;

    const heroEl = document.createElement('div');
    heroEl.className = 'lb-hero';
    const nameEl = this.createHeroNameEl(entry.handle, entry.username);
    const metaEl = document.createElement('div');
    metaEl.className = 'lb-meta';
    metaEl.textContent = `${entry.missions_completed}/10 missions · ${entry.achievements_unlocked}/20 trophies`;
    heroEl.append(nameEl, metaEl);

    const scoreEl = document.createElement('div');
    scoreEl.className = 'lb-score';
    scoreEl.textContent = `${entry.pvp_wins}W`;

    const koEl = document.createElement('div');
    koEl.className = 'lb-meta';
    koEl.textContent = `${entry.pvp_kos} KOs`;

    row.append(rankEl, heroEl, scoreEl, koEl);
    return row;
  }

  private createLeaderboardRow(entry: LeaderboardEntry, rank: number): HTMLDivElement {
    const row = document.createElement('div');
    row.className = entry.player_id === this.api.playerId ? 'lb-row is-me' : 'lb-row';

    const rankEl = document.createElement('div');
    rankEl.className = 'lb-rank';
    rankEl.textContent = `#${rank}`;

    const heroEl = document.createElement('div');
    heroEl.className = 'lb-hero';

    const nameEl = this.createHeroNameEl(entry.handle, entry.username);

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
    this.lastIntegrityPct = -1;
    this.lastIntegrityVisible = false;
    this.lastHpRounded = -1;
    this.lastColorSlot = -1;
    this.lastShielded = false;
    this.lastKoText = '';
    this.currentRunSubmitted = false;
    this.summaryRankPillEl.textContent = 'READY TO SMASH';
    this.summaryRankPillEl.classList.remove('is-best');
    this.closeModal();
    this.styleCalloutEl.classList.remove('visible');
    this.integrityBoxEl.classList.remove('visible');
    this.damageFlashEl.classList.remove('active');
    this.styleCalloutTimer = 0;
    this.damageFlashTimer = 0;
    this.xpPopupCooldown = 0;
    this.pendingPopupXp = 0;
    this.pendingPopupLabel = '';
    for (let i = 0; i < this.popupSlots.length; i++) {
      this.popupSlots[i].active = false;
      this.popupSlots[i].el.style.opacity = '0';
    }
    for (let i = 0; i < this.nameplateSlots.length; i++) {
      this.nameplateSlots[i].root.style.opacity = '0';
    }
  }

  private spawnPopup(
    text: string,
    wx: number,
    wy: number,
    wz: number,
    variant: PopupVariant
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

  private drawRadar(sim: Simulation, cameraYaw: number): void {
    const ctx = this.radarCtx;
    if (!ctx) return;

    const size = 96;
    const half = size * 0.5;
    const scale = (half - 6) / ARENA_HALF_EXTENT;
    const originX = sim.city.centerGx * BLOCK_PITCH;
    const originZ = sim.city.centerGz * BLOCK_PITCH;

    ctx.clearRect(0, 0, size, size);

    // Subtle grid crosshairs
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.14)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(half, 0);
    ctx.lineTo(half, size);
    ctx.moveTo(0, half);
    ctx.lineTo(size, half);
    ctx.stroke();

    // Buildings
    const bCount = sim.city.buildings.length;
    const b0 = sim.state.bountyBuildings[0];
    const b1 = sim.state.bountyBuildings[1];

    for (let b = 0; b < bCount; b++) {
      if (sim.city.isBuildingCollapsed(b)) continue;
      sim.city.getBuildingCenterXZ(b, this.centerScratch);
      const rx = half + (this.centerScratch[0] - originX) * scale;
      const rz = half + (this.centerScratch[1] - originZ) * scale;
      const meta = sim.city.buildings[b];
      const rw = Math.max(3, meta.gridW * CELL_SIZE * scale);
      const rd = Math.max(3, meta.gridD * CELL_SIZE * scale);

      if (b === b0 || b === b1) {
        ctx.fillStyle = b === b0 ? '#facc15' : '#38f9ff';
        ctx.fillRect(rx - rw * 0.5, rz - rd * 0.5, rw, rd);
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1;
        ctx.strokeRect(rx - rw * 0.5 - 1, rz - rd * 0.5 - 1, rw + 2, rd + 2);
      } else {
        ctx.fillStyle = 'rgba(148, 163, 184, 0.55)';
        ctx.fillRect(rx - rw * 0.5, rz - rd * 0.5, rw, rd);
      }
    }

    // Golden Vault Trucks
    for (let i = 0; i < sim.traffic.capacity; i++) {
      if (sim.traffic.active[i] === 0 || sim.traffic.isGoldTruck[i] === 0) continue;
      const gx = half + (sim.traffic.posX[i] - originX) * scale;
      const gz = half + (sim.traffic.posZ[i] - originZ) * scale;
      ctx.fillStyle = '#ffd700';
      ctx.beginPath();
      ctx.arc(gx, gz, 2.5, 0, Math.PI * 2);
      ctx.fill();
    }

    // Rival PvP Superhero dots
    for (let i = 0; i < sim.remotePlayers.length; i++) {
      const rp = sim.remotePlayers[i];
      if (rp.hp <= 0 || rp.koRespawnTimer > 0) continue;
      const rx = half + (rp.pos[0] - originX) * scale;
      const rz = half + (rp.pos[2] - originZ) * scale;
      ctx.fillStyle = getHeroPalette(rp.colorSlot).cssColor;
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(rx, rz, 3.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    // Hero dot & camera view direction
    const p = sim.state.player;
    const hx = half + (p.pos[0] - originX) * scale;
    const hz = half + (p.pos[2] - originZ) * scale;

    ctx.fillStyle = 'rgba(56, 249, 255, 0.25)';
    ctx.beginPath();
    ctx.moveTo(hx, hz);
    const lookAngle = Math.atan2(-Math.cos(cameraYaw), -Math.sin(cameraYaw));
    ctx.arc(hx, hz, 14, lookAngle - 0.4, lookAngle + 0.4);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = getHeroPalette(p.colorSlot).cssColor;
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.arc(hx, hz, 3.6, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }

  update(
    sim: Simulation,
    renderer: GameRenderer,
    cameraYaw: number,
    destructionEvents: readonly DestructionEvent[],
    actionEvents: readonly HeroActionEvent[],
    dt: number
  ): void {
    const p = sim.state.player;

    const xpDelta = p.xp - this.prevXpSnapshot;
    this.prevXpSnapshot = p.xp;

    let sawCollapse = false;
    for (let i = 0; i < actionEvents.length; i++) {
      const ev = actionEvents[i];
      if (ev.type === 'bounty_collapse') {
        sawCollapse = true;
        this.spawnPopup(
          '+1,500 XP BOUNTY!',
          ev.pos[0],
          ev.pos[1] + 3.5,
          ev.pos[2],
          'collapse'
        );
        this.showStyleCallout('BOUNTY TOWER DEMOLISHED! +1,500 XP');
      } else if (ev.type === 'building_collapse') {
        sawCollapse = true;
        this.spawnPopup(
          `+${ev.power * 500} XP COLLAPSE!`,
          ev.pos[0],
          ev.pos[1] + 2.5,
          ev.pos[2],
          'collapse'
        );
      } else if (ev.type === 'hypernova') {
        this.showStyleCallout('HYPERNOVA OVERDRIVE!');
        this.spawnPopup('HYPERNOVA!', ev.pos[0], ev.pos[1] + 2.4, ev.pos[2], 'collapse');
      } else if (ev.type === 'jackpot') {
        this.showStyleCallout('VAULT TRUCK JACKPOT! +750 XP');
        this.spawnPopup('+750 XP JACKPOT!', ev.pos[0], ev.pos[1] + 2.0, ev.pos[2], 'gold');
      } else if (ev.type === 'level_up') {
        const lvl = Math.round(ev.power);
        const unlocked = abilitiesUnlockedAt(lvl).map((a) => ABILITY_LABEL[a]);
        this.showStyleCallout(
          unlocked.length > 0
            ? `LEVEL ${lvl}: ${unlocked.join(' + ')} UNLOCKED!`
            : `LEVEL ${lvl} UPGRADE!`
        );
      }
    }

    if (this.xpPopupCooldown > 0) {
      this.xpPopupCooldown = Math.max(0, this.xpPopupCooldown - dt);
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
      this.pendingPopupXp += xpDelta;
      this.pendingPopupX = sumX * inv;
      this.pendingPopupY = sumY * inv + 2.2;
      this.pendingPopupZ = sumZ * inv;
      if (hasCar) {
        this.pendingPopupVariant = 'gold';
        this.pendingPopupLabel = ' CAR!';
      } else if (hasHydrant) {
        this.pendingPopupVariant = 'cyan';
        this.pendingPopupLabel = ' GEYSER!';
      } else if (this.pendingPopupXp >= 150) {
        this.pendingPopupVariant = 'gold';
      }
    }

    if (this.pendingPopupXp > 0 && this.xpPopupCooldown === 0) {
      this.spawnPopup(
        `+${this.pendingPopupXp} XP${this.pendingPopupLabel}`,
        this.pendingPopupX,
        this.pendingPopupY,
        this.pendingPopupZ,
        this.pendingPopupVariant
      );
      this.pendingPopupXp = 0;
      this.pendingPopupVariant = 'normal';
      this.pendingPopupLabel = '';
      this.xpPopupCooldown = 0.28;
    }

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

    // Pre-allocated 3D Look-At Player Nameplates (zero allocations)
    for (let i = 0; i < PVP_NAMEPLATE_POOL_SIZE; i++) {
      const slot = this.nameplateSlots[i];
      if (i >= sim.remotePlayers.length) {
        slot.root.style.opacity = '0';
        continue;
      }
      const rp = sim.remotePlayers[i];
      if (rp.hp <= 0 || rp.koRespawnTimer > 0) {
        slot.root.style.opacity = '0';
        continue;
      }

      renderer.projectWorldWithLookFactor(
        rp.pos[0],
        rp.pos[1] + 2.65,
        rp.pos[2],
        vw,
        vh,
        this.lookProjScratch
      );
      if (!this.lookProjScratch.visible || this.lookProjScratch.distance > 185) {
        slot.root.style.opacity = '0';
        continue;
      }

      const dot = this.lookProjScratch.lookDot;
      const dist = this.lookProjScratch.distance;
      let lookAlpha = 0;
      if (dot >= 0.8 || (dist < 14 && dot >= 0.48)) {
        lookAlpha = 1.0;
      } else if (dot > 0.64) {
        lookAlpha = (dot - 0.64) / 0.16;
      } else if (dist < 14 && dot > 0.34) {
        lookAlpha = (dot - 0.34) / 0.14;
      }

      if (lookAlpha < 0.03) {
        slot.root.style.opacity = '0';
        continue;
      }

      if (rp.colorSlot !== slot.lastSlot) {
        slot.lastSlot = rp.colorSlot;
        const pal = getHeroPalette(rp.colorSlot);
        slot.dotEl.style.background = pal.cssColor;
        slot.dotEl.style.color = pal.cssColor;
        slot.hpFillEl.style.background = pal.cssColor;
        slot.root.style.borderColor = pal.cssColor;
      }
      if (rp.handle !== slot.lastHandle) {
        slot.lastHandle = rp.handle;
        slot.nameEl.textContent = rp.handle;
      }
      const hpRounded = Math.max(0, Math.round(rp.hp));
      if (hpRounded !== slot.lastHp) {
        slot.lastHp = hpRounded;
        const pct = Math.max(0, Math.min(100, Math.round((rp.hp / Math.max(1, rp.maxHp)) * 100)));
        slot.hpFillEl.style.width = `${pct}%`;
        slot.hpValEl.textContent = `${hpRounded}`;
      }

      slot.root.style.transform = `translate3d(${this.lookProjScratch.x.toFixed(1)}px, ${this.lookProjScratch.y.toFixed(1)}px, 0) translate(-50%, -100%)`;
      slot.root.style.opacity = `${lookAlpha.toFixed(2)}`;
    }

    // Damage vignette decay
    if (this.damageFlashTimer > 0) {
      this.damageFlashTimer = Math.max(0, this.damageFlashTimer - dt);
      if (this.damageFlashTimer === 0) {
        this.damageFlashEl.classList.remove('active');
      }
    }

    // Local Hero HP Bar & Spawn Shield / KO Countdown
    if (p.colorSlot !== this.lastColorSlot) {
      this.lastColorSlot = p.colorSlot;
      this.hudColorDotEl.style.background = getHeroPalette(p.colorSlot).cssColor;
    }
    const hpRounded = Math.max(0, Math.round(p.hp));
    const shielded = p.invulnTimer > 0;
    if (hpRounded !== this.lastHpRounded || shielded !== this.lastShielded) {
      this.lastHpRounded = hpRounded;
      this.lastShielded = shielded;
      const hpPct = Math.max(0, Math.min(100, Math.round((p.hp / Math.max(1, p.maxHp)) * 100)));
      this.hudHpFillEl.style.width = `${hpPct}%`;
      this.hudHpFillEl.classList.toggle('is-shield', shielded);
      this.hudHpFillEl.classList.toggle('is-mid', !shielded && hpPct <= 60 && hpPct > 30);
      this.hudHpFillEl.classList.toggle('is-low', !shielded && hpPct <= 30);
      this.hudHpTextEl.textContent = shielded ? `${hpRounded} SHLD` : `${hpRounded} HP`;
    }
    const koText =
      p.koRespawnTimer > 0 ? `KO · RESPAWNING ${p.koRespawnTimer.toFixed(1)}s` : '';
    if (koText !== this.lastKoText) {
      this.lastKoText = koText;
      this.hudKoStatusEl.classList.toggle('visible', koText.length > 0);
      if (koText.length > 0) {
        this.hudKoStatusEl.textContent = koText;
      }
    }

    // Score / Level / XP bar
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

    // Building Integrity Bar
    const intPct = Math.max(0, Math.min(100, Math.round(sim.state.nearestBuildingIntegrity * 100)));
    const intVisible = sim.state.nearestBuildingId >= 0 && intPct < 99 && intPct > 0;
    if (intVisible !== this.lastIntegrityVisible) {
      this.lastIntegrityVisible = intVisible;
      this.integrityBoxEl.classList.toggle('visible', intVisible);
    }
    if (intVisible && intPct !== this.lastIntegrityPct) {
      this.lastIntegrityPct = intPct;
      const critical = intPct <= 55;
      this.integrityBoxEl.classList.toggle('critical', critical);
      this.integrityTextEl.textContent = critical
        ? `TOWER ${intPct}% CRITICAL!`
        : `TOWER ${intPct}%`;
      this.integrityFillEl.style.width = `${intPct}%`;
    }

    // Tactical Radar (~15Hz) + Live District Arrival Banner
    this.radarFrameCounter += 1;
    if (this.radarFrameCounter % 4 === 0) {
      this.drawRadar(sim, cameraYaw);
      const district = getDistrictAtWorldPos(p.pos[0], p.pos[2]);
      if (district.id !== this.lastDistrictId) {
        const hadPrev = this.lastDistrictId !== null;
        this.lastDistrictId = district.id;
        this.hudDistrictNameEl.textContent = district.shortName;
        this.hudDistrictDotEl.style.background = district.cssColor;
        this.hudDistrictDotEl.style.color = district.cssColor;
        if (hadPrev && sim.largeWorld) {
          this.showStyleCallout(`ENTERING ${district.name}`);
        }
      }
    }

    if (sim.state.mode !== this.lastMode) {
      this.lastMode = sim.state.mode;
      this.btnModeEl.textContent = sim.state.mode === 'blitz' ? 'EXIT BLITZ' : 'START 2M BLITZ';
      this.btnModeEl.classList.toggle('is-sandbox', sim.state.mode === 'sandbox');
    }

    const timerText =
      sim.state.mode === 'blitz' ? `BLITZ ${formatTime(sim.state.timeRemaining)}` : 'FREE ROAM';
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

    if (this.styleCalloutTimer > 0) {
      this.styleCalloutTimer = Math.max(0, this.styleCalloutTimer - dt);
      if (this.styleCalloutTimer === 0) {
        this.styleCalloutEl.classList.remove('visible');
      }
    }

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

    if (sim.state.runFinished !== this.lastRunFinished) {
      this.lastRunFinished = sim.state.runFinished;
      if (sim.state.runFinished) {
        this.showStyleCallout("TIME'S UP — BLITZ COMPLETE!");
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
