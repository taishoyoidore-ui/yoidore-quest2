/**
 * 店舗が「現在、どれクエ提供時間内（提供日・時間）」かを動的に判定する関数
 * @param {Object} store 店舗データ
 * @param {Date} [now=new Date()] 判定基準日時
 * @returns {boolean}
 */
function checkIsOpenToday(store, now = new Date()) {
  if (!store) return false;

  // イベント開催ステータスに応じた利用可能判定
  const activeSeason = window.questApi?.currentSeason;
  if (activeSeason) {
    const info = activeSeason.statusInfo;
    if (info) {
      if (info.isBeforeEvent) return false;
      if (info.isExpired) return false;
      if (info.isCouponUsable) return store.isCouponTarget !== false; // クーポン利用期間中はクーポン取扱対象店舗のみ利用可能（特定日との依存関係なし）
      if (!info.isEventActive) return false;
    } else if (activeSeason.start_date && activeSeason.end_date) {
      const [sy, sm, sd] = String(activeSeason.start_date).split('T')[0].split('-').map(Number);
      const startDate = new Date(sy, sm - 1, sd, 0, 0, 0, 0);
      const [ey, em, ed] = String(activeSeason.end_date).split('T')[0].split('-').map(Number);
      const endDate = new Date(ey, em - 1, ed, 23, 59, 59, 999);
      if (now < startDate || now > endDate) {
        return false;
      }
    }
  }

  // 1. 提供日リスト（YYYY-MM-DD配列）の解決
  const availableDates = window.questApi ? window.questApi.resolveStoreAvailableDates(store, activeSeason) : [];
  if (availableDates.length === 0) return false;

  const rawHours = String(store.hours || store.conditions?.hours || '').trim();
  if (!rawHours) return false;

  const pad = n => String(n).padStart(2, '0');
  const todayStr = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const yestDate = new Date(now);
  yestDate.setDate(yestDate.getDate() - 1);
  const yesterdayStr = `${yestDate.getFullYear()}-${pad(yestDate.getMonth() + 1)}-${pad(yestDate.getDate())}`;

  // 全角数字・全角コロン等を半角に正規化
  const normalizeStr = (str) => {
    return str
      .replace(/[０-９]/g, s => String.fromCharCode(s.charCodeAt(0) - 0xFEE0))
      .replace(/：/g, ':')
      .replace(/[\s\u3000]+/g, ' ');
  };

  const cleanHours = normalizeStr(rawHours).replace(/[A-Za-z]{3}\s+[A-Za-z]{3}\s+\d{1,2}\s+1899\s*/gi, '').trim();

  // 2. 営業時間帯の解析と判定（複数時間帯・深夜翌日跨ぎ対応）
  const timeSlots = cleanHours.split(/[,、/／\n\r]+/).map(s => s.trim()).filter(Boolean);
  if (timeSlots.length === 0) return false;

  const curMinutes = now.getHours() * 60 + now.getMinutes();

  for (const slot of timeSlots) {
    const match = slot.match(/(翌)?\s*(\d{1,2})(?::(\d{2})|時(?:(\d{2})分?)?)?(?::\d{2})?\s*[〜～\-–—~]\s*(翌)?\s*(\d{1,2})(?::(\d{2})|時(?:(\d{2})分?)?)?(?::\d{2})?/);
    if (!match) continue;

    let startH = parseInt(match[2], 10);
    const startM = parseInt(match[3] || match[4] || '0', 10);
    const endIsNext = Boolean(match[5]);
    let endH = parseInt(match[6], 10);
    const endM = parseInt(match[7] || match[8] || '0', 10);

    if (isNaN(startH) || isNaN(startM) || isNaN(endH) || isNaN(endM)) continue;

    if (endH >= 24) {
      endH = endH % 24;
    }

    const startMinutes = startH * 60 + startM;
    const endMinutes = endH * 60 + endM;

    const isOvernight = endIsNext || endMinutes <= startMinutes;

    if (!isOvernight) {
      if (availableDates.includes(todayStr)) {
        if (curMinutes >= startMinutes && curMinutes < endMinutes) {
          return true;
        }
      }
    } else {
      if (curMinutes >= startMinutes) {
        if (availableDates.includes(todayStr)) {
          return true;
        }
      } else if (curMinutes < endMinutes) {
        if (availableDates.includes(yesterdayStr)) {
          return true;
        }
      }
    }
  }

  return false;
}

// グローバル公開
window.checkIsOpenToday = checkIsOpenToday;

/**
 * イベント期間ステータスに応じた店舗のバッジ種別とテキストを返却する関数
 * @param {Object} store 店舗データ
 * @returns {{ badgeClass: string, text: string }}
 */
function getStoreStatusBadge(store) {
  const activeSeason = window.questApi?.currentSeason;
  const info = activeSeason?.statusInfo;
  if (info) {
    if (info.isBeforeEvent) {
      return { badgeClass: 'status-prep', text: '開催準備中' };
    }
    if (info.isExpired) {
      return { badgeClass: 'status-ended', text: '全期間終了' };
    }

    if (info.isCouponUsable) {
      if (store && store.isCouponTarget !== false) {
        return { badgeClass: 'status-coupon', text: 'クーポン利用可能' };
      }
      return { badgeClass: 'status-closed', text: 'クーポン対象外' };
    }
  }
  // isEventActive または statusInfo未定義時
  if (store && store.isOpenToday) {
    return { badgeClass: 'status-open', text: 'どれクエ対応中' };
  } else {
    return { badgeClass: 'status-closed', text: 'どれクエ対象時間外' };
  }
}
window.getStoreStatusBadge = getStoreStatusBadge;

/**
 * URLやQRコード読み取り文字列からマイルストーン特典達成ID (claim_tier / tier_id) を安全・確実に抽出
 * (LINE LIFFの liff.state パラメータ、通常クエリ、ハッシュフラグメント、生URL、プレーンIDすべてに対応)
 * @param {string} input 
 * @returns {string|null} 達成特典ランクID（例: "1", "2", "3"）または null
 */
function extractClaimTierParam(input = window.location.href) {
  if (!input) return null;
  const str = String(input).trim();

  // 1. プレーンなIDまたはtier文字列 (例: "1", "2", "tier-1", "claim-tier-1", "tier_1")
  if (/^(tier[-_]?|claim[-_]?tier[-_]?)?\d+$/i.test(str)) {
    return str.replace(/^(tier[-_]?|claim[-_]?tier[-_]?)/i, '');
  }

  try {
    // 2. URLオブジェクトからパラメータ抽出
    const url = new URL(str, window.location.origin);
    
    // 2.1 標準クエリパラメータ
    let tier = url.searchParams.get('claim_tier') || 
               url.searchParams.get('tier_id') || 
               (url.searchParams.get('action') === 'claim_tier' ? url.searchParams.get('tier') : null) || 
               url.searchParams.get('tier');
    if (tier) return String(tier).trim();

    // 2.2 LIFF state パラメータ (?liff.state=%3Fclaim_tier%3D1, /?claim_tier=1 等)
    const liffState = url.searchParams.get('liff.state');
    if (liffState) {
      const decodedState = decodeURIComponent(liffState);
      const stateMatch = decodedState.match(/[?&#](?:claim_tier|tier_id|tier)=([^&#]+)/i);
      if (stateMatch) return decodeURIComponent(stateMatch[1]).trim();
      try {
        const dummyUrl = new URL(decodedState.startsWith('/') ? `https://dummy.local${decodedState}` : (decodedState.startsWith('?') ? `https://dummy.local/${decodedState}` : decodedState));
        const tierFromState = dummyUrl.searchParams.get('claim_tier') || dummyUrl.searchParams.get('tier_id') || dummyUrl.searchParams.get('tier');
        if (tierFromState) return String(tierFromState).trim();
      } catch (e) {}
    }

    // 2.3 ハッシュフラグメント (#/?claim_tier=1, #claim_tier=1 等)
    if (url.hash) {
      const hashClean = url.hash.replace(/^#\/?/, '');
      const hashQuery = hashClean.includes('?') ? hashClean.split('?')[1] : hashClean;
      const hashParams = new URLSearchParams(hashQuery);
      const tierFromHash = hashParams.get('claim_tier') || hashParams.get('tier_id') || hashParams.get('tier');
      if (tierFromHash) return String(tierFromHash).trim();
      const hashMatch = url.hash.match(/[?&#](?:claim_tier|tier_id|tier)=([^&#]+)/i);
      if (hashMatch) return decodeURIComponent(hashMatch[1]).trim();
    }
  } catch (e) {}

  // 3. 正規表現でのフォールバック抽出
  const rawMatch = str.match(/[?&#](?:claim_tier|tier_id|tier)=([^&#]+)/i);
  if (rawMatch) return decodeURIComponent(rawMatch[1]).trim();

  return null;
}

window.extractClaimTierParam = extractClaimTierParam;

/**
 * 金額・料金の表示整形関数 (数値・文字列・範囲表記に安全に対応)
 * @param {string|number} price 
 * @param {boolean} isQuest 
 * @returns {{ text: string, hasTax: boolean, isFree: boolean } | null}
 */
function formatPriceDisplay(price, isQuest = false) {
  if (price === null || price === undefined || price === '') {
    return isQuest ? { text: '参加無料', hasTax: false, isFree: true } : null;
  }
  const str = String(price).trim();
  if (str === '0' || str === '0円' || str === '無料' || str === 'なし' || str === '不要') {
    return isQuest ? { text: '参加無料', hasTax: false, isFree: true } : null;
  }

  const hasTax = str.includes('税込');
  const cleanNumStr = str.replace(/[,，]/g, '');

  // 純粋な数値（カンマ付き含む）の場合は「¥1,000」とする
  if (/^\d+(\.\d+)?$/.test(cleanNumStr)) {
    const num = Math.round(parseFloat(cleanNumStr));
    return {
      text: `¥${num.toLocaleString()}`,
      hasTax: false,
      isFree: false
    };
  }

  // 文字列（すでに「円」や「〜」や「男性2000円」等）は余計な記号をつけずそのまま出力
  return {
    text: str,
    hasTax: hasTax,
    isFree: false
  };
}

window.formatPriceDisplay = formatPriceDisplay;

class YoidoreQuestApp {
  constructor() {
    if (window.debugLog) window.debugLog('🚀 YoidoreQuestApp 起動開始');
    
    // URLパラメータからマイルストーン達成QRアクセスの事前チェック
    const hasClaimTier = extractClaimTierParam(window.location.href);

    this.currentView = hasClaimTier ? 'quest-book' : 'top';
    this.selectedStore = null;
    this.soundEnabled = true;
    this.audioCtx = null;
    this.isStarted = Boolean(hasClaimTier);
    this.lastStoresScrollY = 0;
    
    // フィルター状態
    this.filters = {
      area: 'ALL',
      category: 'ALL',
      style: 'ALL',
      type: 'ALL',
      takeout: 'ALL',
      date: 'ALL',
      openToday: false,
      quest: false,
      organizer: false,
      searchQuery: ''
    };

    // ドラクエ風カスケードサブウィンドウ状態
    this.cascadeState = null;
    this.questCascadeState = null;

    // 特典達成QRから直接アクセス時はスタートオーバーレイを即座に非表示
    if (hasClaimTier) {
      const overlay = document.getElementById('start-overlay');
      if (overlay) {
        overlay.style.display = 'none';
      }
    }

    // 初期履歴の登録 (ブラウザバック用 - file://プロトコル等でのSecurityError対策)
    try {
      if (window.history && window.history.replaceState) {
        window.history.replaceState({
          view: this.currentView,
          selectedStoreId: null,
          filters: { ...this.filters }
        }, '');
      }
    } catch (e) {
      if (window.debugLog) window.debugLog('⚠️ history.replaceStateスキップ: ' + e.message);
    }

    try {
      this.initAudio();
      this.initEvents();
      if (!hasClaimTier) {
        this.initPrologueDemo();
        this.render();
      }
      this.initQuestSystem();
      if (window.debugLog) window.debugLog('✅ アプリ初期化完了');
    } catch (err) {
      alert('【初期化エラー】' + err.message);
      if (window.debugLog) window.debugLog('❌ 初期化エラー: ' + err.stack);
    }
  }

  escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  // バッジカラー（HEX）の安全な正規化とRGBA変換ヘルパー
  normalizeBadgeColor(color, fallback = '#facc15') {
    const raw = String(color || '').trim();
    if (/^#[0-9a-fA-F]{6}$/.test(raw)) return raw;
    if (/^#[0-9a-fA-F]{3}$/.test(raw)) {
      return '#' + raw[1] + raw[1] + raw[2] + raw[2] + raw[3] + raw[3];
    }
    return fallback;
  }

  hexToRgba(hex, alpha = 0.4) {
    const clean = this.normalizeBadgeColor(hex, '#facc15').slice(1);
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }

  // 日付フォーマット補助 (例: 2026-08-01 -> 2026年8月1日(土))
  formatDateWithDay(dStr) {
    if (!dStr) return '';
    const parts = String(dStr).split('T')[0].split(/[-/]/);
    if (parts.length >= 3) {
      const y = parseInt(parts[0], 10);
      const m = parseInt(parts[1], 10);
      const d = parseInt(parts[2], 10);
      const dateObj = new Date(y, m - 1, d);
      const dayNames = ['日', '月', '火', '水', '木', '金', '土'];
      const dayName = isNaN(dateObj.getTime()) ? '' : `(${dayNames[dateObj.getDay()]})`;
      return `${y}年${m}月${d}日${dayName}`;
    }
    return String(dStr);
  }

  // 短縮日付フォーマット (例: 2026-08-01 -> 8/1(土))
  formatShortDateWithDay(dStr) {
    if (!dStr) return '';
    const parts = String(dStr).split('T')[0].split(/[-/]/);
    if (parts.length >= 3) {
      const y = parseInt(parts[0], 10);
      const m = parseInt(parts[1], 10);
      const d = parseInt(parts[2], 10);
      const dateObj = new Date(y, m - 1, d);
      const dayNames = ['日', '月', '火', '水', '木', '金', '土'];
      const dayName = isNaN(dateObj.getTime()) ? '' : `(${dayNames[dateObj.getDay()]})`;
      return `${m}/${d}${dayName}`;
    }
    return String(dStr);
  }

  // 店舗のイベント期間中における提供日配列（YYYY-MM-DD）を取得
  getStoreAvailableDates(store, season = window.questApi?.currentSeason) {
    if (!store) return [];
    if (window.questApi && typeof window.questApi.resolveStoreAvailableDates === 'function') {
      return window.questApi.resolveStoreAvailableDates(store, season);
    }
    return [];
  }

  // 店舗のイベント期間中における「実営業日数（提供日数）」を計算
  getStoreEventDaysCount(store, season = window.questApi?.currentSeason) {
    return this.getStoreAvailableDates(store, season).length;
  }

  // イベント開催期間内の各提供日と提供店舗数の配列（1軒以上ある日のみ）を取得
  getAvailableDatesWithCount() {
    const allStores = this.getStores();
    const activeSeason = window.questApi?.currentSeason;
    const seasonDates = window.questApi && typeof window.questApi.getSeasonDateList === 'function'
      ? window.questApi.getSeasonDateList(activeSeason)
      : [];
    const baseDates = seasonDates.length > 0
      ? seasonDates
      : Array.from(new Set(allStores.flatMap(s => this.getStoreAvailableDates(s, activeSeason)))).sort();

    return baseDates
      .map(dStr => {
        const count = allStores.filter(s => this.getStoreAvailableDates(s, activeSeason).includes(dStr)).length;
        return { date: dStr, count };
      })
      .filter(item => item.count > 0);
  }

  // 獲得済み特典ティア配列（または獲得段階数）から勇者称号・レベルデータを取得 (reward_tiers 連動)
  getHeroTitleForTierCount(unlockedTiersOrCount = []) {
    const activeSeason = window.questApi?.currentSeason || {};
    const activeSeasonId = activeSeason.id || 2;
    const rewardTiers = (window.questApi && window.questApi.rewardTiers && window.questApi.rewardTiers.length > 0)
      ? window.questApi.rewardTiers.filter(t => !t.season_id || Number(t.season_id) === Number(activeSeasonId))
      : [];
    
    // 必要軒数順（昇順）にソート
    const sortedTiers = [...rewardTiers].sort((a, b) => (Number(a.required_visits) || 0) - (Number(b.required_visits) || 0));

    // レベル計算:
    // 未達成ならLv.1、マイルストーン達成時は獲得した最高位特典の「必要来店店舗数」がそのままLv値（5軒達成でLv.5、20軒達成でLv.20等）となる
    const unlockedTiers = Array.isArray(unlockedTiersOrCount)
      ? [...unlockedTiersOrCount].sort((a, b) => (Number(a.required_visits) || 0) - (Number(b.required_visits) || 0))
      : sortedTiers.slice(0, Math.max(0, Number(unlockedTiersOrCount) || 0));

    if (unlockedTiers.length === 0) {
      const initTitle = (activeSeason.initial_hero_title && typeof activeSeason.initial_hero_title === 'string')
        ? activeSeason.initial_hero_title.trim()
        : '';
      const initColor = activeSeason.initial_badge_color || '#94a3b8';
      return {
        level: 1,
        title: initTitle,
        badge_color: initColor,
        description: '初期冒険者'
      };
    }

    const highestUnlockedTier = unlockedTiers[unlockedTiers.length - 1];

    // 全店制覇（最高特典）達成時のレベル表記は数字ではなく「MAX」
    const isAllStores = Boolean(
      highestUnlockedTier && (
        highestUnlockedTier.is_all_stores ||
        /全店|全軒|全件/.test(highestUnlockedTier.title || '')
      )
    );
    // 件数とレベル数字の完全連動（例: 5軒ならLv.5、20軒ならLv.20、全店制覇ならLv.MAX）
    const currentLv = isAllStores ? 'MAX' : (Number(highestUnlockedTier?.required_visits) || 1);

    // 達成した最高位特典のDB登録称号をそのまま反映（未設定時は空文字。プログラムによる過剰な推測補完は行わない）
    const activeTitle = (highestUnlockedTier?.hero_title && typeof highestUnlockedTier.hero_title === 'string')
      ? highestUnlockedTier.hero_title.trim()
      : '';
    const activeBadgeColor = highestUnlockedTier?.badge_color || '#facc15';
    const activeDesc = highestUnlockedTier?.description || (isAllStores ? '全軒制覇の勇者' : `${currentLv}軒制覇の勇者`);

    return {
      level: currentLv,
      title: activeTitle,
      badge_color: activeBadgeColor,
      description: activeDesc
    };
  }

  // 互換用メソッド
  getHeroTitleForVisits(count = 0) {
    return this.getHeroTitleForTierCount(count);
  }

  getStores(seasonId = null) {
    let list = [];
    if (window.questApi && window.questApi.stores && window.questApi.stores.length > 0) {
      list = window.questApi.stores;
    }
    if (seasonId) {
      return list.filter(s => Number(s.season_id) === Number(seasonId) && s.is_participating !== false);
    }
    return list.filter(s => s.is_participating !== false);
  }

  getAreas() {
    const stores = this.getStores();
    if (stores.length > 0) {
      const areas = Array.from(new Set(stores.map(s => s.area))).filter(Boolean);
      const orderPriority = ['駅前', '三軒家東', '三軒家西', '泉尾', '千島', '平尾', '南恩加島', '鶴町'];
      areas.sort((a, b) => {
        const idxA = orderPriority.indexOf(a);
        const idxB = orderPriority.indexOf(b);
        if (idxA !== -1 && idxB !== -1) return idxA - idxB;
        if (idxA !== -1) return -1;
        if (idxB !== -1) return 1;
        return a.localeCompare(b, 'ja');
      });
      return areas;
    }
    return [];
  }

  getCategories() {
    const stores = this.getStores();
    if (stores.length > 0) {
      const categories = Array.from(new Set(stores.map(s => s.category))).filter(Boolean);
      if (categories.length > 0) return categories;
    }
    return [];
  }

  getStyles() {
    const stores = this.getStores();
    if (stores.length > 0) {
      const styles = Array.from(new Set(stores.map(s => s.style))).filter(Boolean);
      if (styles.length > 0) return styles;
    }
    return [];
  }

  getTypes() {
    const stores = this.getStores();
    if (stores.length > 0) {
      const types = Array.from(new Set(stores.map(s => s.type))).filter(Boolean);
      if (types.length > 0) return types;
    }
    return [];
  }

  /* ------------------------------------------------------------------------
   * Supabase & LIFF クエストシステム初期化
   * ------------------------------------------------------------------------ */
  async initQuestSystem() {
    if (window.questApi) {
      // URLパラメータからのマイルストーン特典達成検出 (LINE LIFFのliff.stateや通常パラメータ・ハッシュを全自動解析)
      const claimTierId = extractClaimTierParam(window.location.href);

      try {
        await window.questApi.initAuth();
        
        // 友だち限定セーフティガード判定 (未登録またはブロック中の場合は画面をロック)
        if (window.questApi.isFriend === false) {
          const gateOverlay = document.getElementById('friendship-gate-overlay');
          const startOverlay = document.getElementById('start-overlay');
          const syncLoader = document.getElementById('qr-claim-sync-loader');
          if (syncLoader) syncLoader.style.display = 'none';
          if (startOverlay) startOverlay.style.display = 'none';
          if (gateOverlay) gateOverlay.style.display = 'flex';
          return;
        }
        
        // シーズン・設定・店舗・特典・履歴データを並列取得で高速化
        const [curSeason, seasons, stores] = await Promise.all([
          window.questApi.getCurrentSeason(),
          window.questApi.getSeasons(),
          window.questApi.getStores()
        ]);

        if (curSeason && curSeason.start_date && curSeason.end_date) {
          const periodBadge = document.getElementById('start-period-badge');
          const periodText = `📅 ${this.formatDateWithDay(curSeason.start_date)} 〜 ${this.formatDateWithDay(curSeason.end_date)} 開催`;
          if (periodBadge) {
            periodBadge.textContent = periodText;
          }
          try {
            localStorage.setItem('yoidore_cached_season_period', periodText);
          } catch (e) {}
        }

        if (stores && stores.length > 0) {
          window.STORES_DATA = stores;
        }

        // 特典設定・クーポン履歴・グッズ引換状況を並列取得
        await Promise.all([
          window.questApi.getRewardTiers(),
          window.questApi.getUserCoupons(),
          window.questApi.getGoodsRedemptionCounts()
        ]);

        const claimTierId = extractClaimTierParam(window.location.href);

        if (claimTierId) {
          // スタート画面オーバーレイを確実に非表示にして冒険の書にセット
          const overlay = document.getElementById('start-overlay');
          if (overlay) overlay.style.display = 'none';
          this.isStarted = true;
          this.currentView = 'quest-book';

          // URLパラメータを安全にクリーンアップ（再読み込み時の重複達成防止）
          try {
            if (window.history && window.history.replaceState) {
              const cleanUrl = window.location.pathname;
              window.history.replaceState({
                view: 'quest-book',
                selectedStoreId: null,
                filters: { ...this.filters }
              }, '', cleanUrl);
            }
          } catch (e) {}

          await this.handleClaimMilestoneTier(claimTierId);
        } else {
          this.render();
        }
      } catch (e) {
        console.warn('Quest system initialization failed:', e);
        this.render();
      } finally {
        // 同期ローダーをスムーズにフェードアウト・非表示
        const syncLoader = document.getElementById('qr-claim-sync-loader');
        if (syncLoader) {
          syncLoader.style.opacity = '0';
          setTimeout(() => {
            syncLoader.style.display = 'none';
          }, 300);
        }
      }
    }
  }

  /* ------------------------------------------------------------------------
   * Web Audio API (ファミコン風効果音)
   * ------------------------------------------------------------------------ */
  initAudio() {
    // ユーザーインタラクション時にAudioContextを初期化
    const unlockAudio = () => {
      if (!this.audioCtx) {
        const AudioContext = window.AudioContext || window.webkitAudioContext;
        if (AudioContext) {
          this.audioCtx = new AudioContext();
        }
      }
      if (this.audioCtx && this.audioCtx.state === 'suspended') {
        this.audioCtx.resume();
      }
      document.removeEventListener('click', unlockAudio);
      document.removeEventListener('touchstart', unlockAudio);
    };
    document.addEventListener('click', unlockAudio);
    document.addEventListener('touchstart', unlockAudio);

    // スタートジングル音源のプリロード
    try {
      this.startAudio = new Audio('mp3/jingle_item01.mp3');
      this.startAudio.preload = 'auto';
    } catch (e) {}
  }

  /* ------------------------------------------------------------------------
   * 冒険の幕開けジングルSE（mp3/jingle_item01.mp3）
   * ------------------------------------------------------------------------ */
  playStartSE() {
    if (!this.soundEnabled) return;
    try {
      if (this.startAudio) {
        this.startAudio.currentTime = 0;
        this.startAudio.volume = 0.65;
        this.startAudio.play().catch(() => {
          this.playTone(880, 0.12, 'square');
        });
      } else {
        const audio = new Audio('mp3/jingle_item01.mp3');
        audio.volume = 0.65;
        audio.play().catch(() => {
          this.playTone(880, 0.12, 'square');
        });
      }
    } catch (e) {
      this.playTone(880, 0.12, 'square');
    }
  }

  /* ------------------------------------------------------------------------
   * 起動タイトル放置プロローグデモ（オープニングデモ）
   * ------------------------------------------------------------------------ */
  initPrologueDemo() {
    if (this.isStarted) return;
    this.prologueIdleTimer = null;
    this.prologueTypingTimer = null;
    this.prologueLoopTimer = null;
    this.isPrologueDemoActive = false;

    // 4.5秒の放置タイマーを開始
    this.resetPrologueIdleTimer();

    // デモコンテナまたはオーバーレイ全体のタップでゲーム開始
    const demoContainer = document.getElementById('prologue-demo-container');
    if (demoContainer) {
      demoContainer.addEventListener('click', (e) => {
        e.stopPropagation();
        this.startGame();
      });
    }

    const overlay = document.getElementById('start-overlay');
    if (overlay) {
      overlay.addEventListener('click', () => {
        if (this.isPrologueDemoActive) {
          this.startGame();
        }
      });
    }
  }

  resetPrologueIdleTimer() {
    if (this.prologueIdleTimer) clearTimeout(this.prologueIdleTimer);
    if (this.isStarted) return;
    this.prologueIdleTimer = setTimeout(() => {
      this.startPrologueDemo();
    }, 4500);
  }

  startPrologueDemo() {
    if (this.isStarted || this.isPrologueDemoActive) return;
    const overlay = document.getElementById('start-overlay');
    const textEl = document.getElementById('prologue-demo-text');
    if (!overlay || !textEl) return;

    // 表示するプロローグ文を取得（DB設定優先・未設定時はデモスキップ）
    const currentSeason = (window.questApi && window.questApi.currentSeason) || {};
    const rawText = currentSeason.overview || '';
    if (!rawText.trim()) return;

    this.isPrologueDemoActive = true;
    overlay.classList.add('demo-mode');

    textEl.innerHTML = '<span class="prologue-cursor"></span>';
    let index = 0;
    if (this.prologueTypingTimer) clearInterval(this.prologueTypingTimer);
    if (this.prologueLoopTimer) clearTimeout(this.prologueLoopTimer);

    // 1文字ずつタイプ表示
    this.prologueTypingTimer = setInterval(() => {
      if (this.isStarted || !this.isPrologueDemoActive) {
        clearInterval(this.prologueTypingTimer);
        return;
      }

      if (index < rawText.length) {
        index++;
        const currentSub = this.escapeHtml(rawText.substring(0, index)).replace(/\n/g, '<br>');
        textEl.innerHTML = currentSub + '<span class="prologue-cursor"></span>';
      } else {
        clearInterval(this.prologueTypingTimer);
        textEl.innerHTML = this.escapeHtml(rawText).replace(/\n/g, '<br>');

        // 読み終えてから約10秒間放置されたら、タイトル画面に戻してループ（アーケード風アトラクトモード）
        this.prologueLoopTimer = setTimeout(() => {
          this.stopPrologueDemo(false);
        }, 10000);
      }
    }, 45);
  }

  stopPrologueDemo(shouldCancelTimer = true) {
    this.isPrologueDemoActive = false;
    if (this.prologueTypingTimer) clearInterval(this.prologueTypingTimer);
    if (this.prologueLoopTimer) clearTimeout(this.prologueLoopTimer);
    if (this.prologueIdleTimer) clearTimeout(this.prologueIdleTimer);

    const overlay = document.getElementById('start-overlay');
    if (overlay) {
      overlay.classList.remove('demo-mode');
    }

    if (!shouldCancelTimer && !this.isStarted) {
      this.resetPrologueIdleTimer();
    }
  }

  startGame() {
    this.stopPrologueDemo(true);
    if (window.debugLog) window.debugLog('▶ PUSH STARTがクリックされました');
    
    // 即座にオーバーレイを非表示（CSSアニメーションとdisplay:none併用）
    const overlay = document.getElementById('start-overlay');
    if (overlay) {
      overlay.classList.add('fade-out');
      overlay.style.display = 'none';
      if (window.debugLog) window.debugLog('✨ スタートオーバーレイを非表示にしました');
    }
    this.isStarted = true;

    try {
      if (!this.audioCtx) {
        const AudioContext = window.AudioContext || window.webkitAudioContext;
        if (AudioContext) {
          this.audioCtx = new AudioContext();
        }
      }
      if (this.audioCtx && this.audioCtx.state === 'suspended') {
        this.audioCtx.resume();
      }
    } catch (e) {
      if (window.debugLog) window.debugLog('⚠️ 音声初期化スキップ: ' + e.message);
    }

    try {
      this.playStartSE();
    } catch (e) {}

    try {
      this.render();
    } catch (e) {
      console.error('Render error in startGame:', e);
    }
  }

  playTone(freq, duration, type = 'square') {
    if (!this.soundEnabled || !this.audioCtx) return;
    try {
      const osc = this.audioCtx.createOscillator();
      const gain = this.audioCtx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, this.audioCtx.currentTime);
      gain.gain.setValueAtTime(0.08, this.audioCtx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, this.audioCtx.currentTime + duration);
      osc.connect(gain);
      gain.connect(this.audioCtx.destination);
      osc.start();
      osc.stop(this.audioCtx.currentTime + duration);
    } catch (e) {}
  }

  playCursorSE() {
    this.playTone(440, 0.05, 'square');
  }

  playSelectSE() {
    this.playTone(880, 0.08, 'square');
  }

  playBackSE() {
    this.playTone(330, 0.08, 'square');
  }

  /* ハンコ・スタンプ押下SE（ポンッ！という気持ちいい打撃音） */
  playStampSE() {
    if (!this.soundEnabled || !this.audioCtx) return;
    try {
      if (this.audioCtx.state === 'suspended') {
        this.audioCtx.resume();
      }
      const now = this.audioCtx.currentTime;

      // 1. 低音インパクト（ボムッ/ポンッ）
      const osc = this.audioCtx.createOscillator();
      const gain = this.audioCtx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(190, now);
      osc.frequency.exponentialRampToValueAtTime(45, now + 0.12);

      gain.gain.setValueAtTime(0.3, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.14);

      osc.connect(gain);
      gain.connect(this.audioCtx.destination);
      osc.start(now);
      osc.stop(now + 0.15);

      // 2. スタンプの紙接触アタック音（ピシッ）
      const clickOsc = this.audioCtx.createOscillator();
      const clickGain = this.audioCtx.createGain();
      clickOsc.type = 'square';
      clickOsc.frequency.setValueAtTime(600, now);
      clickOsc.frequency.exponentialRampToValueAtTime(100, now + 0.04);

      clickGain.gain.setValueAtTime(0.18, now);
      clickGain.gain.exponentialRampToValueAtTime(0.001, now + 0.05);

      clickOsc.connect(clickGain);
      clickGain.connect(this.audioCtx.destination);
      clickOsc.start(now);
      clickOsc.stop(now + 0.06);
    } catch (e) {}
  }

  playFanfareSE() {
    if (!this.soundEnabled || !this.audioCtx) return;
    try {
      const now = this.audioCtx.currentTime;
      const notes = [
        { freq: 523.25, duration: 0.1, delay: 0 },      // C5
        { freq: 523.25, duration: 0.1, delay: 0.12 },   // C5
        { freq: 523.25, duration: 0.1, delay: 0.24 },   // C5
        { freq: 659.25, duration: 0.35, delay: 0.36 },  // E5
        { freq: 587.33, duration: 0.15, delay: 0.72 },  // D5
        { freq: 783.99, duration: 0.6, delay: 0.9 }     // G5
      ];
      notes.forEach(n => {
        const osc = this.audioCtx.createOscillator();
        const gain = this.audioCtx.createGain();
        osc.type = 'square';
        osc.frequency.setValueAtTime(n.freq, now + n.delay);
        gain.gain.setValueAtTime(0.12, now + n.delay);
        gain.gain.exponentialRampToValueAtTime(0.001, now + n.delay + n.duration);
        osc.connect(gain);
        gain.connect(this.audioCtx.destination);
        osc.start(now + n.delay);
        osc.stop(now + n.delay + n.duration);
      });
    } catch (e) {}
  }

  /* ドラクエ完全再現 8bit レベルアップ・ファンファーレSE */
  playLevelUpSE() {
    if (!this.soundEnabled || !this.audioCtx) return;
    try {
      if (this.audioCtx.state === 'suspended') {
        this.audioCtx.resume();
      }
      const now = this.audioCtx.currentTime;

      // 共通トーン生成ヘルパー（ファミコンAPU再現）
      const playTone = (freq, startTime, duration, type = 'square', peakGain = 0.12, isLong = false) => {
        const osc = this.audioCtx.createOscillator();
        const gain = this.audioCtx.createGain();
        osc.type = type;
        osc.frequency.setValueAtTime(freq, startTime);

        // クリックノイズ防止のアタック
        gain.gain.setValueAtTime(0.0001, startTime);
        gain.gain.linearRampToValueAtTime(peakGain, startTime + 0.006);

        if (isLong) {
          // 最終ロングトーンはサステインを保ちつつ自然にディケイ
          gain.gain.setValueAtTime(peakGain, startTime + duration * 0.35);
          gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);
        } else {
          // 歯切れの良いスタッカート
          gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);
        }

        osc.connect(gain);
        gain.connect(this.audioCtx.destination);
        osc.start(startTime);
        osc.stop(startTime + duration + 0.02);
      };

      // テンポ設定（BPM 約160相当）
      const t16 = 0.075; // 16分音符 (75ms)
      const t8 = 0.15;   // 8分音符 (150ms)

      // --- 1. 主旋律 (Lead: 矩形波 50% パルス) ---
      // 冒頭の駆け上がり (ファ - ソ - ラ - シ♭)
      playTone(349.23, now,          t16 * 0.92, 'square', 0.12); // F4
      playTone(392.00, now + t16,    t16 * 0.92, 'square', 0.12); // G4
      playTone(440.00, now + t16 * 2, t16 * 0.92, 'square', 0.12); // A4
      playTone(466.16, now + t16 * 3, t16 * 0.92, 'square', 0.12); // Bb4

      // テッ・テッ・テッ・テー♪ (ド - ラ - ド - 高ファ)
      const phraseStart = now + t16 * 4;
      playTone(523.25, phraseStart,          t8 * 0.72, 'square', 0.13); // C5
      playTone(440.00, phraseStart + t8,     t8 * 0.72, 'square', 0.13); // A4
      playTone(523.25, phraseStart + t8 * 2, t8 * 0.72, 'square', 0.13); // C5
      playTone(698.46, phraseStart + t8 * 3, 1.15,      'square', 0.14, true); // F5

      // --- 2. 和音・ハモリ (Harmony: 矩形波 3度/6度下 & コードトーン) ---
      playTone(440.00, phraseStart,          t8 * 0.72, 'square', 0.08); // A4
      playTone(349.23, phraseStart + t8,     t8 * 0.72, 'square', 0.08); // F4
      playTone(440.00, phraseStart + t8 * 2, t8 * 0.72, 'square', 0.08); // A4
      playTone(523.25, phraseStart + t8 * 3, 1.15,      'square', 0.09, true); // C5
      playTone(440.00, phraseStart + t8 * 3, 1.15,      'square', 0.07, true); // A4

      // --- 3. ベース音 (Bass: ファミコン特有の三角波 Triangle) ---
      playTone(174.61, phraseStart,          t8 * 0.85, 'triangle', 0.14); // F3
      playTone(174.61, phraseStart + t8,     t8 * 0.85, 'triangle', 0.14); // F3
      playTone(174.61, phraseStart + t8 * 2, t8 * 0.85, 'triangle', 0.14); // F3
      playTone(174.61, phraseStart + t8 * 3, 1.15,      'triangle', 0.15, true); // F3
      playTone(87.31,  phraseStart + t8 * 3, 1.15,      'triangle', 0.12, true); // F2

    } catch (e) {
      console.warn('Level up sound failed:', e);
    }
  }

  toggleSound() {
    this.soundEnabled = !this.soundEnabled;
    const btn = document.getElementById('sound-toggle-btn');
    if (btn) {
      btn.textContent = this.soundEnabled ? '🔊 音声 ON' : '🔇 音声 OFF';
    }
    if (this.soundEnabled) this.playSelectSE();
  }

  /* ------------------------------------------------------------------------
   * イベント初期化
   * ------------------------------------------------------------------------ */
  initEvents() {
    // スタートボタン
    const startBtn = document.getElementById('start-game-btn');
    if (startBtn) {
      startBtn.addEventListener('click', () => {
        if (window.debugLog) window.debugLog('🖱️ start-game-btn クリックイベント発火');
        this.startGame();
      });
    }

    // サウンド切り替えボタン
    const soundBtn = document.getElementById('sound-toggle-btn');
    if (soundBtn) {
      soundBtn.addEventListener('click', () => this.toggleSound());
    }

    // ヘッダー「◀ もどる」ボタン
    const headerBackBtn = document.getElementById('header-back-btn');
    if (headerBackBtn) {
      headerBackBtn.addEventListener('click', () => {
        if (window.debugLog) window.debugLog('🖱️ ヘッダーもどるボタン クリック');
        this.goBack();
      });
    }

    // カスケード（多段ウィンドウ）背景タップで1段階戻る
    const cascadeOverlay = document.getElementById('cascade-overlay');
    if (cascadeOverlay) {
      cascadeOverlay.addEventListener('click', (e) => {
        if (e.target.id === 'cascade-overlay') {
          this.stepBackCascade();
        }
      });
    }

    // スティッキー絞り込みバーのタップで最上部（絞り込みフォーム）へスムーズスクロール
    const stickyBar = document.getElementById('sticky-filter-bar');
    if (stickyBar) {
      stickyBar.addEventListener('click', () => {
        this.playSelectSE();
        window.scrollTo({ top: 0, behavior: 'smooth' });
      });
    }

    // ブラウザバック / スワイプ戻りイベント (PopState)
    window.addEventListener('popstate', (e) => {
      this.handlePopState(e);
    });

    // スクロール時のスマート絞り込みバー表示制御
    window.addEventListener('scroll', () => {
      this.updateStickyFilterBar();
    });

    // ナビゲーションバー
    const navMapBtn = document.getElementById('nav-btn-map');
    if (navMapBtn && window.APP_CONFIG?.mapUrl) {
      navMapBtn.href = window.APP_CONFIG.mapUrl;
    }
    const navItems = document.querySelectorAll('.nav-item');
    if (window.debugLog) window.debugLog('ナビゲーション登録件数: ' + navItems.length);

    navItems.forEach(item => {
      item.addEventListener('click', (e) => {
        const targetView = item.dataset.targetView;
        if (window.debugLog) window.debugLog('🖱️ ナビクリック: ' + targetView);

        this.closeCascade();

        if (targetView === 'qr-scan' || item.id === 'nav-btn-qr-scan') {
          e.preventDefault();
          this.playSelectSE();
          this.openQrScannerModal();
          return;
        }

        if (targetView === 'map' || item.id === 'nav-btn-map') {
          e.preventDefault();
          this.playSelectSE();
          const mapUrl = window.APP_CONFIG?.mapUrl || 'https://maps.app.goo.gl/SqskFzoxuso7NwwL8';
          window.open(mapUrl, '_blank');
          return;
        }

        e.preventDefault();
        if (targetView) {
          this.playSelectSE();
          if (targetView === 'stores-all') {
            if (this.currentView === 'stores') {
              this.resetFilters();
            }
            this.navigateTo('stores');
          } else {
            this.navigateTo(targetView);
          }
        }
      });
    });
  }

  /* ------------------------------------------------------------------------
   * スティッキースマート絞り込みバーの動的更新
   * ------------------------------------------------------------------------ */
  updateStickyFilterBar() {
    const stickyBar = document.getElementById('sticky-filter-bar');
    if (!stickyBar) return;
    // ドラクエ風シンプルUIでは酒場一覧上部の絞り込みバーを表示しない
    stickyBar.classList.add('hidden');
  }

  /* ------------------------------------------------------------------------
   * 1つ前の画面に戻る処理
   * ------------------------------------------------------------------------ */
  goBack() {
    if (this.cascadeState || this.questCascadeState) {
      this.stepBackCascade();
      return;
    }
    this.playBackSE();
    if (window.history.length > 1) {
      window.history.back();
    } else {
      // 履歴がない場合のフォールバック
      if (this.currentView === 'detail') {
        this.navigateTo('stores');
      } else {
        this.navigateTo('top');
      }
    }
  }

  /* ------------------------------------------------------------------------
   * ブラウザバック・スワイプ戻り時のハンドリング
   * ------------------------------------------------------------------------ */
  handlePopState(e) {
    this.playBackSE();
    if (e.state && e.state.view) {
      if (e.state.filters) {
        this.filters = { ...e.state.filters };
      }
      if (e.state.selectedStoreId) {
        const stores = this.getStores() || [];
        this.selectedStore = stores.find(s => s.id === e.state.selectedStoreId) || null;
      }
      this.navigateTo(e.state.view, null, true);
    } else {
      // stateが無い場合はトップ画面へ
      this.navigateTo('top', null, true);
    }
  }

  resetFilters() {
    this.filters = {
      area: 'ALL',
      category: 'ALL',
      style: 'ALL',
      type: 'ALL',
      takeout: 'ALL',
      date: 'ALL',
      openToday: false,
      quest: false,
      organizer: false,
      searchQuery: ''
    };
    this.lastStoresScrollY = 0;
    this.updateHistoryFilters();
  }

  /* ------------------------------------------------------------------------
   * 現在の履歴ステートの絞り込み条件を最新に同期
   * ------------------------------------------------------------------------ */
  updateHistoryFilters() {
    try {
      if (window.history && window.history.replaceState) {
        const currentState = window.history.state || {};
        window.history.replaceState({
          ...currentState,
          view: this.currentView,
          selectedStoreId: this.selectedStore ? this.selectedStore.id : null,
          filters: { ...this.filters }
        }, '');
      }
    } catch (e) {
      console.warn('history.replaceState is not supported in this context:', e);
    }
  }

  /* ------------------------------------------------------------------------
   * 画面遷移とメッセージ更新
   * ------------------------------------------------------------------------ */
  navigateTo(view, extraData = null, isPopState = false) {
    this.closeCascade();
    if (view === 'map') {
      const mapUrl = window.APP_CONFIG?.mapUrl || 'https://maps.app.goo.gl/SqskFzoxuso7NwwL8';
      window.open(mapUrl, '_blank');
      return;
    }

    // 店舗一覧画面から別画面（詳細など）へ遷移する際、現在のスクロール位置を保存
    if (this.currentView === 'stores' && view !== 'stores') {
      this.lastStoresScrollY = window.scrollY || window.pageYOffset || (document.documentElement ? document.documentElement.scrollTop : 0) || 0;
    }

    if (this.currentView !== view || (extraData && extraData.store)) {
      this._currentTypedMessage = null;
    }

    this.currentView = view;
    if (extraData && extraData.store) {
      this.selectedStore = extraData.store;
    }

    // History API に画面状態をプッシュ (popstate による遷移でない場合のみ - file://でのエラー対策)
    try {
      if (!isPopState && window.history && window.history.pushState) {
        window.history.pushState({
          view: view,
          selectedStoreId: this.selectedStore ? this.selectedStore.id : null,
          filters: { ...this.filters }
        }, '');
      }
    } catch (e) {
      console.warn('history.pushState is not supported in this context:', e);
    }

    // ヘッダー「◀ もどる」ボタンの表示/非表示切り替え (トップ画面以外で表示)
    const headerBackBtn = document.getElementById('header-back-btn');
    if (headerBackBtn) {
      if (view === 'top') {
        headerBackBtn.classList.add('hidden');
      } else {
        headerBackBtn.classList.remove('hidden');
      }
    }

    // ボトムナビのハイライト更新
    document.querySelectorAll('.nav-item').forEach(nav => {
      nav.classList.remove('active');
      if (nav.dataset.targetView === view) {
        nav.classList.add('active');
      }
    });

    this.render();
    this.updateStickyFilterBar();

    // 店舗一覧画面に戻ってきた場合は前回のスクロール位置を復元、それ以外は最上部へ
    if (view === 'stores' && this.lastStoresScrollY > 0) {
      const targetY = this.lastStoresScrollY;
      requestAnimationFrame(() => {
        window.scrollTo(0, targetY);
      });
      setTimeout(() => {
        window.scrollTo(0, targetY);
      }, 50);
    } else {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }

  // メッセージウィンドウのタイピング演出（3行固定・同一メッセージ再タイピング抑止対応）
  typeMessage(text, force = false) {
    if (this._suppressNextTypeMessage) {
      this._suppressNextTypeMessage = false;
      return;
    }
    const msgEl = document.getElementById('rpg-message-text');
    if (!msgEl) return;
    if (!force && this._currentTypedMessage === text) {
      return;
    }
    this._currentTypedMessage = text;
    msgEl.textContent = '';
    let i = 0;
    
    // 既存タイマーをクリア
    if (this.msgTimer) clearInterval(this.msgTimer);

    if (this.audioCtx && this.audioCtx.state === 'suspended') {
      this.audioCtx.resume();
    }

    this.msgTimer = setInterval(() => {
      if (i < text.length) {
        msgEl.textContent += text.charAt(i);
        if (i % 2 === 0) this.playTone(300 + Math.random() * 100, 0.02, 'sine');
        i++;
      } else {
        clearInterval(this.msgTimer);
      }
    }, 25);
  }

    // アプリ共通フッターバージョン表示HTML
  getFooterVersionHTML() {
    const v = (window.APP_CONFIG && window.APP_CONFIG.version) || 'v2026.12.15.07';
    return `
      <div class="app-footer-version">
        <div>大正酔いどれクエスト 公式ガイド</div>
        <div class="version-pill">
          <span>⚙️ app version:</span>
          <strong style="color:#e2e8f0;">${v}</strong>
        </div>
      </div>
    `;
  }

  /* ------------------------------------------------------------------------
   * メインレンダリングルーティン
   * ------------------------------------------------------------------------ */
  render() {
    const stores = this.getStores();
    // 各店舗の今日・現在営業フラグを動的に更新
    if (typeof checkIsOpenToday === 'function' && stores.length > 0) {
      stores.forEach(store => {
        store.isOpenToday = checkIsOpenToday(store);
      });
    }

    const container = document.getElementById('view-container');
    if (!container) return;

    container.innerHTML = '';

    switch (this.currentView) {
      case 'top':
        this.renderTopView(container);
        break;
      case 'quest-book':
        this.renderQuestBookView(container);
        break;
      case 'stores':
        this.renderStoresView(container);
        break;
      case 'detail':
        this.renderDetailView(container);
        break;
      default:
        this.renderTopView(container);
    }
  }

  /* ------------------------------------------------------------------------
   * 開催ステータスに応じた店舗バッジ取得
   * ------------------------------------------------------------------------ */
  getStoreStatusBadge(store) {
    return getStoreStatusBadge(store);
  }

  /* ------------------------------------------------------------------------
   * 3.1 トップ画面 (酒場案内所 - スマホ版ドラクエ風コマンド＆カスケードウィンドウ)
   * ------------------------------------------------------------------------ */
  matchesArea(store, areaValue) {
    if (!areaValue || areaValue === 'ALL') return true;
    if (areaValue === '駅前') {
      return ['駅前', '三軒家東', '三軒家西'].includes(store.area);
    }
    return store.area === areaValue;
  }

  getAreaDisplayLabel(area) {
    return area === '駅前' ? '駅前（三軒家周辺）' : area;
  }

  renderTopView(container) {
    const allStores = this.getStores();
    const organizerCount = allStores.filter(s => s.isOrganizer).length;
    const takeoutCount = allStores.filter(s => s.isTakeout).length;
    const openCount = allStores.filter(s => s.isOpenToday).length;
    const questCount = allStores.filter(s => s.isQuestActive).length;
    const dateCount = this.getAvailableDatesWithCount().length;
    const areaCount = this.getAreas().length;
    const catCount = this.getCategories().length;
    const styleCount = this.getStyles().length;
    const typeCount = this.getTypes().length;

    const currentSeason = (window.questApi && window.questApi.currentSeason) || {};
    const overviewText = (currentSeason.overview || '').trim();
    const guideSteps = (currentSeason.guide_steps && Array.isArray(currentSeason.guide_steps) && currentSeason.guide_steps.length > 0) ? currentSeason.guide_steps : [];
    const rulesNotes = currentSeason.rules_notes || '';

    // 開催ステータスに応じた動的メッセージ設定（3行固定枠に収まる文字数に最適化）
    const statusInfo = currentSeason.statusInfo;
    let topMessage = '大正酔いどれクエストへ ようこそ！\nコマンドを えらんで 冒険をはじめよう！';

    if (statusInfo) {
      if (statusInfo.isBeforeEvent) {
        const startShort = currentSeason.start_date ? this.formatShortDateWithDay(currentSeason.start_date) : '';
        const daysUntilText = (statusInfo.daysUntilEventStart !== undefined) ? `（あと${statusInfo.daysUntilEventStart}日）` : '';
        topMessage = `【開催準備中】${startShort}開幕！${daysUntilText}\nコマンドから 酒場を予習しよう！`;
      } else if (statusInfo.isEventActive) {
        const daysLeftText = (statusInfo.daysLeftEvent !== undefined) ? `（残り${statusInfo.daysLeftEvent}日）` : '';
        topMessage = `ただいま イベント開催中！${daysLeftText}\nコマンドから 酒場をさがそう！`;
      } else if (statusInfo.isCouponUsable) {
        const couponEndStr = currentSeason.coupon_valid_until ? `（${this.formatShortDateWithDay(currentSeason.coupon_valid_until)}まで）` : '';
        topMessage = `【クーポン利用期間】${couponEndStr}\nコマンドから 対象酒場をさがそう！`;
      } else if (statusInfo.isExpired) {
        topMessage = '今期のイベントは 終了しました。\nご参加 ありがとうございました！';
      }
    }

    if (this.isStarted) {
      this.typeMessage(topMessage);
    }

    const topCommands = [
      { action: 'quest', label: 'お遊びゲームがある酒場', count: questCount, unit: '軒' },
      { action: 'today', label: statusInfo?.isCouponUsable ? 'クーポンが使える酒場' : 'どれクエ対応中の酒場', count: openCount, unit: '軒' },
      { action: 'date', label: '提供日から探す', count: dateCount, unit: '日間' },
      { action: 'area', label: 'エリアから探す', count: areaCount, unit: 'エリア' },
      { action: 'category', label: '酒場の種類から探す', count: catCount, unit: '種類' },
      { action: 'style', label: '席スタイルから探す', count: styleCount, unit: '種' },
      { action: 'type', label: '酔いどれタイプから探す', count: typeCount, unit: '種' },
      { action: 'takeout', label: 'テイクアウトOKな酒場', count: takeoutCount, unit: '軒' },
      { action: 'organizer', label: '運営店一覧', count: organizerCount, unit: '軒' }
    ];
    const visibleTopCommands = allStores.length > 0
      ? topCommands.filter(cmd => cmd.count > 0)
      : topCommands;

    container.innerHTML = `
      <!-- スマホ版ドラクエ風 コマンドウィンドウ (縦1列リスト・ボタン色統一・0件非表示) -->
      <div class="dq-window gold-window" style="margin-top: 10px;">
        <div class="dq-title-plate">◆ コマンド</div>
        <div class="dq-command-list">
          ${visibleTopCommands.map(cmd => `
            <button type="button" class="dq-cmd-btn" data-action="${cmd.action}">
              <span class="cmd-text">${this.escapeHtml(cmd.label)}</span>
              <span class="cmd-count">${cmd.count}${cmd.unit}</span>
            </button>
          `).join('')}
        </div>
      </div>

      <!-- 冒険の心得ウィンドウ -->
      <div class="dq-window" style="margin-top: 20px;">
        <div class="dq-title-plate">◆ 冒険の心得</div>
        <div style="display:flex; flex-direction:column; gap:10px; margin-top:4px;">
          ${overviewText ? `
            <div style="background: rgba(255,255,255,0.05); border: 1px solid rgba(247,208,112,0.4); border-radius: 6px; padding: 10px 12px; font-size: 13px; line-height: 1.65;">
              ${this.escapeHtml(overviewText).replace(/\n/g, '<br>')}
            </div>
          ` : ''}

          ${guideSteps.length > 0 ? guideSteps.map((st, idx) => `
            <div class="guide-step-card">
              <div class="guide-step-header">
                <span>${idx === 0 ? '⚔️' : (idx === 1 ? '📱' : '🎁')}</span>
                <span>${this.escapeHtml(st.step || `其の${idx + 1}`)}【${this.escapeHtml(st.title || '')}】</span>
              </div>
              <div class="guide-step-desc">${this.escapeHtml(st.desc || '')}</div>
            </div>
          `).join('') : (!overviewText && !rulesNotes ? '<div style="padding:12px; text-align:center; color:#94a3b8; font-size:13px;">冒険の心得はまだ登録されていません</div>' : '')}

          ${rulesNotes ? `
            <div class="guide-rules-box">
              <div class="guide-rules-title">⚠️ 注意事項</div>
              <div class="guide-rules-content">${this.escapeHtml(rulesNotes).replace(/\n/g, '<br>')}</div>
            </div>
          ` : ''}
        </div>
      </div>

      ${this.getFooterVersionHTML()}
    `;

    // コマンドクリックイベント (カスケードウィンドウを展開)
    container.querySelectorAll('.dq-cmd-btn').forEach(btn => {
      btn.addEventListener('mouseenter', () => this.playCursorSE());
      btn.addEventListener('click', () => {
        this.playSelectSE();
        const action = btn.dataset.action;
        this.openCascadeStep1(action);
      });
    });
  }

  /* ------------------------------------------------------------------------
   * ドラクエ風カスケード（多段重なり）サブウィンドウ制御 (案内所)
   * ------------------------------------------------------------------------ */
  getCascadeCommandDef(cmdKey) {
    const allStores = this.getStores();
    const areas = this.getAreas();
    const isCouponPhase = Boolean(window.questApi?.currentSeason?.statusInfo?.isCouponUsable);

    switch (cmdKey) {
      case 'date': {
        const dateItems = this.getAvailableDatesWithCount();
        return {
          cmdTitle: '提供日から探す',
          step1Title: 'いつの酒場を さがす？',
          hasStep2: false,
          isCalendarGrid: true,
          choices: dateItems.map(item => ({
            id: item.date,
            label: this.formatShortDateWithDay(item.date),
            dateStr: item.date,
            num: item.count,
            count: `${item.count}軒`,
            filterKey: 'date',
            filterVal: item.date
          }))
        };
      }
      case 'area':
        return {
          cmdTitle: 'エリアから探す',
          step1Title: 'どのエリアを さがす？',
          hasStep2: true,
          choices: areas
            .map(area => {
              const num = allStores.filter(s => this.matchesArea(s, area)).length;
              return {
                id: area,
                label: this.getAreaDisplayLabel(area),
                num,
                count: `${num}軒`,
                filterKey: 'area',
                filterVal: area
              };
            })
            .filter(c => c.num > 0)
        };
      case 'category':
        return {
          cmdTitle: '酒場の種類から探す',
          step1Title: 'どのジャンルを さがす？',
          hasStep2: true,
          choices: this.getCategories()
            .map(cat => {
              const num = allStores.filter(s => s.category === cat).length;
              return {
                id: cat,
                label: cat,
                num,
                count: `${num}軒`,
                filterKey: 'category',
                filterVal: cat
              };
            })
            .filter(c => c.num > 0)
        };
      case 'style':
        return {
          cmdTitle: '席スタイルから探す',
          step1Title: 'どのスタイルで のむ？',
          hasStep2: true,
          choices: this.getStyles()
            .map(st => {
              const num = allStores.filter(s => s.style === st).length;
              return {
                id: st,
                label: st,
                num,
                count: `${num}軒`,
                filterKey: 'style',
                filterVal: st
              };
            })
            .filter(c => c.num > 0)
        };
      case 'type':
        return {
          cmdTitle: '酔いどれタイプから探す',
          step1Title: 'どのタイプで のむ？',
          hasStep2: true,
          choices: this.getTypes()
            .map(tp => {
              const num = allStores.filter(s => s.type === tp).length;
              return {
                id: tp,
                label: tp,
                num,
                count: `${num}軒`,
                filterKey: 'type',
                filterVal: tp
              };
            })
            .filter(c => c.num > 0)
        };
      case 'quest':
        return {
          cmdTitle: 'お遊びゲームがある酒場',
          step1Title: 'どのエリアから さがす？',
          hasStep2: false,
          baseFilter: { quest: true },
          choices: [
            {
              id: 'ALL',
              label: 'すべてのエリア',
              num: allStores.filter(s => s.isQuestActive).length,
              count: `${allStores.filter(s => s.isQuestActive).length}軒`,
              filterKey: 'area',
              filterVal: 'ALL'
            },
            ...areas.map(area => {
              const num = allStores.filter(s => s.isQuestActive && this.matchesArea(s, area)).length;
              return {
                id: area,
                label: this.getAreaDisplayLabel(area),
                num,
                count: `${num}軒`,
                filterKey: 'area',
                filterVal: area
              };
            })
          ].filter(c => c.num > 0)
        };
      case 'today':
        return {
          cmdTitle: isCouponPhase ? 'クーポンが使える酒場' : 'どれクエ対応中の酒場',
          step1Title: 'どのエリアから さがす？',
          hasStep2: false,
          baseFilter: { openToday: true },
          choices: [
            {
              id: 'ALL',
              label: 'すべてのエリア',
              num: allStores.filter(s => s.isOpenToday).length,
              count: `${allStores.filter(s => s.isOpenToday).length}軒`,
              filterKey: 'area',
              filterVal: 'ALL'
            },
            ...areas.map(area => {
              const num = allStores.filter(s => s.isOpenToday && this.matchesArea(s, area)).length;
              return {
                id: area,
                label: this.getAreaDisplayLabel(area),
                num,
                count: `${num}軒`,
                filterKey: 'area',
                filterVal: area
              };
            })
          ].filter(c => c.num > 0)
        };
      case 'takeout':
        return {
          cmdTitle: 'テイクアウトOKな酒場',
          step1Title: 'どのエリアから さがす？',
          hasStep2: false,
          baseFilter: { takeout: 'YES' },
          choices: [
            {
              id: 'ALL',
              label: 'すべてのエリア',
              num: allStores.filter(s => s.isTakeout).length,
              count: `${allStores.filter(s => s.isTakeout).length}軒`,
              filterKey: 'area',
              filterVal: 'ALL'
            },
            ...areas.map(area => {
              const num = allStores.filter(s => s.isTakeout && this.matchesArea(s, area)).length;
              return {
                id: area,
                label: this.getAreaDisplayLabel(area),
                num,
                count: `${num}軒`,
                filterKey: 'area',
                filterVal: area
              };
            })
          ].filter(c => c.num > 0)
        };
      case 'organizer':
        return {
          cmdTitle: '運営店一覧',
          step1Title: 'どの条件で みる？',
          hasStep2: false,
          baseFilter: { organizer: true },
          choices: [
            {
              id: 'ALL',
              label: 'すべての運営店を見る',
              num: allStores.filter(s => s.isOrganizer).length,
              count: `${allStores.filter(s => s.isOrganizer).length}軒`,
              filterKey: null,
              filterVal: null
            },
            {
              id: 'OPEN',
              label: isCouponPhase ? 'クーポンが使える運営店のみ' : 'いま対応中の運営店のみ',
              num: allStores.filter(s => s.isOrganizer && s.isOpenToday).length,
              count: `${allStores.filter(s => s.isOrganizer && s.isOpenToday).length}軒`,
              filterKey: 'openToday',
              filterVal: true
            }
          ].filter(c => c.num > 0)
        };
      default:
        return null;
    }
  }

  openCascadeStep1(cmdKey) {
    const def = this.getCascadeCommandDef(cmdKey);
    if (!def || def.choices.length === 0) return;

    this.questCascadeState = null;
    this.cascadeState = {
      cmdKey,
      def,
      step1Choice: null
    };

    // Step2が無いコマンドで有効な選択肢が1つだけ（例：対応中の運営店が0軒で「すべての運営店を見る」のみ）の場合は直接一覧へ
    if (!def.hasStep2 && def.choices.length === 1) {
      this.openCascadeStep2(def.choices[0]);
      return;
    }

    this.renderCascadeStage();
  }

  openCascadeStep2(choiceObj) {
    if (!this.cascadeState) return;
    const def = this.cascadeState.def;

    // Step2が無いコマンド（お遊びゲーム・対応中・テイクアウト・運営店）はそのまま酒場一覧へ
    if (!def.hasStep2) {
      this.resetFilters();
      if (def.baseFilter) {
        Object.assign(this.filters, def.baseFilter);
      }
      if (choiceObj.filterKey) {
        this.filters[choiceObj.filterKey] = choiceObj.filterVal;
      }
      this.closeCascade();
      this.navigateTo('stores');
      return;
    }

    // Step2のサブ条件（対応中・お遊びゲーム・テイクアウト）がすべて0軒で「すべての酒場を見る」しかない場合は直接一覧へ
    const allStores = this.getStores();
    const step1Stores = allStores.filter(st => {
      if (choiceObj.filterKey === 'area') return this.matchesArea(st, choiceObj.filterVal);
      return st[choiceObj.filterKey] === choiceObj.filterVal;
    });
    const openCount = step1Stores.filter(st => st.isOpenToday).length;
    const questCount = step1Stores.filter(st => st.isQuestActive).length;
    const takeoutCount = step1Stores.filter(st => st.isTakeout).length;

    if (openCount === 0 && questCount === 0 && takeoutCount === 0) {
      this.resetFilters();
      if (choiceObj.filterKey) {
        this.filters[choiceObj.filterKey] = choiceObj.filterVal;
      }
      this.closeCascade();
      this.navigateTo('stores');
      return;
    }

    // Step2（「どの酒場を？」の重なりウィンドウ）を開く
    this.cascadeState.step1Choice = choiceObj;
    this.renderCascadeStage();
  }

  stepBackCascade() {
    if (this.questCascadeState) {
      this.playBackSE();
      if (this.questCascadeState.step === 2) {
        this.questCascadeState.step = 1;
        this.renderQuestCascadeStage();
      } else {
        this.closeCascade();
      }
      return;
    }
    if (!this.cascadeState) return;
    this.playBackSE();
    if (this.cascadeState.step1Choice) {
      // Step2 から Step1 に戻る
      this.cascadeState.step1Choice = null;
      this.renderCascadeStage();
    } else {
      // Step1 から 案内所トップに戻る
      this.closeCascade();
    }
  }

  closeCascade() {
    this.cascadeState = null;
    this.questCascadeState = null;
    const overlay = document.getElementById('cascade-overlay');
    const stage = document.getElementById('cascade-stage');
    if (overlay) overlay.classList.add('hidden');
    if (stage) stage.innerHTML = '';
  }

  renderCascadeStage() {
    const overlay = document.getElementById('cascade-overlay');
    const stage = document.getElementById('cascade-stage');
    if (!overlay || !stage || !this.cascadeState) return;

    overlay.classList.remove('hidden');
    const s = this.cascadeState;
    const def = s.def;
    const hasStep2Open = Boolean(s.step1Choice);
    const isCouponPhase = Boolean(window.questApi?.currentSeason?.statusInfo?.isCouponUsable);

    let step1BodyHtml = '';
    if (def.isCalendarGrid) {
      const pad = n => String(n).padStart(2, '0');
      const now = new Date();
      const todayIso = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
      const dayNames = ['日', '月', '火', '水', '木', '金', '土'];

      const calCellsHtml = def.choices.map(c => {
        const dStr = String(c.dateStr || c.id || '');
        const parts = dStr.split('T')[0].split('-');
        const m = parts.length >= 3 ? parseInt(parts[1], 10) : '';
        const d = parts.length >= 3 ? parseInt(parts[2], 10) : dStr;
        const dtObj = parts.length >= 3 ? new Date(parseInt(parts[0], 10), m - 1, d) : null;
        const dayIdx = (dtObj && !isNaN(dtObj.getTime())) ? dtObj.getDay() : -1;
        const wName = dayIdx >= 0 ? dayNames[dayIdx] : '';
        const isToday = (dStr === todayIso);
        const dayClass = dayIdx === 0 ? 'is-sun' : (dayIdx === 6 ? 'is-sat' : '');

        return `
          <button type="button" class="dq-cal-cell active dq-cal-cmd-btn ${isToday ? 'is-today' : ''} ${dayClass}" data-choice-id="${this.escapeHtml(c.id)}">
            <div class="cal-date">${m}/${d}</div>
            <div class="cal-day">(${wName})</div>
            <div class="cal-count">${this.escapeHtml(c.count)}</div>
          </button>
        `;
      }).join('');

      step1BodyHtml = `
        <div class="dq-calendar-grid is-interactive">
          ${calCellsHtml}
        </div>
      `;
    } else {
      const step1ButtonsHtml = def.choices.map(c => {
        const isSelected = s.step1Choice && s.step1Choice.id === c.id;
        return `
          <button type="button" class="dq-cmd-btn ${isSelected ? 'is-selected' : ''}" data-choice-id="${this.escapeHtml(c.id)}">
            <span class="cmd-text">${this.escapeHtml(c.label)}</span>
            <span class="cmd-count">${this.escapeHtml(c.count)}</span>
          </button>
        `;
      }).join('');

      step1BodyHtml = `
        <div class="dq-sub-grid">
          ${step1ButtonsHtml}
        </div>
      `;
    }

    let step2Html = '';
    if (hasStep2Open) {
      const allStores = this.getStores();
      const step1Stores = allStores.filter(st => {
        if (s.step1Choice.filterKey === 'area') return this.matchesArea(st, s.step1Choice.filterVal);
        return st[s.step1Choice.filterKey] === s.step1Choice.filterVal;
      });
      const allCount = step1Stores.length;
      const openCount = step1Stores.filter(st => st.isOpenToday).length;
      const questCount = step1Stores.filter(st => st.isQuestActive).length;
      const takeoutCount = step1Stores.filter(st => st.isTakeout).length;

      const step2Options = [
        { mode: 'ALL', label: 'すべての酒場を見る', count: allCount },
        { mode: 'OPEN', label: isCouponPhase ? 'クーポンが使える酒場のみ' : 'いま対応中の酒場のみ', count: openCount },
        { mode: 'QUEST', label: 'お遊びゲームがある酒場', count: questCount },
        { mode: 'TAKEOUT', label: 'テイクアウトOKな酒場', count: takeoutCount }
      ].filter(opt => opt.count > 0);

      step2Html = `
        <div class="dq-window gold-window dq-subwindow-step2">
          <div class="dq-title-plate">◆ どの酒場を？</div>
          <div style="font-size:12px; color:var(--text-yellow); font-weight:bold; margin-bottom:8px; text-align:center;">
            選択中：【${this.escapeHtml(s.step1Choice.label)}】
          </div>
          <div class="dq-sub-grid">
            ${step2Options.map(opt => `
              <button type="button" class="dq-cmd-btn" data-step2="${opt.mode}">
                <span class="cmd-text">${this.escapeHtml(opt.label)}</span>
                <span class="cmd-count">${opt.count}軒</span>
              </button>
            `).join('')}
          </div>
          <button type="button" class="dq-cancel-btn" id="btn-cascade-back-step2">◀ もどる</button>
        </div>
      `;
    }

    stage.innerHTML = `
      <!-- 親コマンドの小窓（左上パンくず） -->
      <div class="dq-stack-crumb">
        <span>▶</span>
        <span>${this.escapeHtml(def.cmdTitle)}</span>
      </div>

      <!-- 第1階層サブウィンドウ (縦1列リストまたは5列カレンダー) -->
      <div class="dq-window gold-window dq-subwindow-step1 ${hasStep2Open ? 'is-behind' : ''}">
        <div class="dq-title-plate">◆ ${this.escapeHtml(def.step1Title)}</div>
        ${step1BodyHtml}
        <button type="button" class="dq-cancel-btn" id="btn-cascade-back-step1">◀ もどる</button>
      </div>

      <!-- 第2階層サブウィンドウ（重なって前面に出現） -->
      ${step2Html}
    `;

    // Step1 の選択肢クリック（通常コマンドボタン＆カレンダーセルボタン共通）
    stage.querySelectorAll('.dq-subwindow-step1 [data-choice-id]').forEach(btn => {
      btn.addEventListener('mouseenter', () => this.playCursorSE());
      btn.addEventListener('click', () => {
        this.playSelectSE();
        const cid = btn.dataset.choiceId;
        const choiceObj = def.choices.find(c => c.id === cid);
        if (choiceObj) {
          this.openCascadeStep2(choiceObj);
        }
      });
    });

    // Step1 もどるボタン & 背面ウィンドウタップでStep1へ戻る
    const back1 = document.getElementById('btn-cascade-back-step1');
    if (back1) {
      back1.addEventListener('click', () => this.stepBackCascade());
    }
    const behindStep1 = stage.querySelector('.dq-subwindow-step1.is-behind');
    if (behindStep1) {
      behindStep1.addEventListener('click', (e) => {
        if (!e.target.closest('.dq-cmd-btn') && !e.target.closest('#btn-cascade-back-step1')) {
          this.stepBackCascade();
        }
      });
    }

    // Step2 の選択肢クリック（最終決定 ➔ 酒場一覧へ）
    stage.querySelectorAll('.dq-subwindow-step2 .dq-cmd-btn').forEach(btn => {
      btn.addEventListener('mouseenter', () => this.playCursorSE());
      btn.addEventListener('click', () => {
        this.playSelectSE();
        const mode = btn.dataset.step2;
        this.resetFilters();
        if (s.step1Choice && s.step1Choice.filterKey) {
          this.filters[s.step1Choice.filterKey] = s.step1Choice.filterVal;
        }
        if (mode === 'OPEN') this.filters.openToday = true;
        if (mode === 'QUEST') this.filters.quest = true;
        if (mode === 'TAKEOUT') this.filters.takeout = 'YES';

        this.closeCascade();
        this.navigateTo('stores');
      });
    });

    // Step2 もどるボタン
    const back2 = document.getElementById('btn-cascade-back-step2');
    if (back2) {
      back2.addEventListener('click', () => this.stepBackCascade());
    }
  }

  /* ------------------------------------------------------------------------
   * 冒険の書 (Quest Book / Passport) 画面 (即時同期レンダリング)
   * ------------------------------------------------------------------------ */
  renderQuestBookView(container) {
    const user = (window.questApi && window.questApi.currentUser) || {
      displayName: '酔いどれ勇者',
      pictureUrl: 'assets/banner.png'
    };

    const activeSeason = window.questApi?.currentSeason || { id: 2, name: '' };
    const seasonId = activeSeason.id || 2;
    const seasonName = activeSeason.name || '';

    // メモリ上のキャッシュデータから即時同期レンダリング (0ms)
    const seasonStores = this.getStores(seasonId);
    const seasonRewardTiers = (window.questApi?.rewardTiers && window.questApi.rewardTiers.length > 0)
      ? window.questApi.rewardTiers 
      : [];
    const seasonCoupons = window.questApi?.userCoupons || [];

    // 参加店舗のみを対象とする
    const stores = (seasonStores || []).filter(s => s.is_participating !== false);
    const targetStoresCount = stores.filter(s => s.isCouponTarget !== false).length;
    const userCoupons = seasonCoupons || [];
    const rewardTiers = seasonRewardTiers;

    // 獲得済みマイルストーン段階数の算出
    const unlockedTiers = rewardTiers.filter(t => userCoupons.some(c => Number(c.reward_tier_id) === Number(t.id) || (t.reward_type === 'goods' && (c.goods_name === t.goods_name || c.goods_name === t.title))));
    const unlockedTierCount = unlockedTiers.length;

    // 称号・レベル計算 (獲得済み特典マイルストーン配列から直接最高位を参照)
    const matchedHero = this.getHeroTitleForTierCount(unlockedTiers);
    const heroTitle = matchedHero.title || '';
    const heroLv = matchedHero.level || 1;
    const safeHeroColor = this.normalizeBadgeColor(matchedHero.badge_color, '#facc15');
    const heroGlow = this.hexToRgba(safeHeroColor, 0.42);
    const heroGlowInner = this.hexToRgba(safeHeroColor, 0.18);
    const heroStyleVars = `--hero-color:${safeHeroColor}; --hero-glow:${heroGlow}; --hero-glow-inner:${heroGlowInner};`;
    const heroDesc = matchedHero.description || '';

    const info = activeSeason?.statusInfo;
    const isExpired = info ? info.isExpired : false;
    const isCouponUsable = info ? info.isCouponUsable : true;
    const couponStartDateStr = info?.couponStartDateStr || '';
    const couponEndDateStr = activeSeason?.coupon_valid_until || '';
    const couponStartFormatted = couponStartDateStr ? this.formatShortDateWithDay(couponStartDateStr) : '';
    const couponEndFormatted = couponEndDateStr ? this.formatShortDateWithDay(couponEndDateStr) : '';
    const hasCouponPeriod = Boolean(couponStartFormatted && couponEndFormatted);
    const couponPeriodText = hasCouponPeriod
      ? `${couponStartFormatted} 〜 ${couponEndFormatted}`
      : (couponStartFormatted ? `${couponStartFormatted} 〜` : '');

    // 冒険の書ナビゲーションメッセージの動的設定（3行固定枠に収まる文字数に最適化）
    const availableCoupons = userCoupons.filter(c => c.reward_type !== 'goods' && c.status !== 'used');
    const hasAnyCouponTier = userCoupons.some(c => c.reward_type !== 'goods');
    const hasAvailableCoupons = availableCoupons.length > 0;
    const hasAllUsedCoupons = hasAnyCouponTier && availableCoupons.length === 0;

    if (isExpired) {
      this.typeMessage('イベント期間は 終了しました。\nこれまでの 冒険の記録を確認できます。');
    } else if (info?.isBeforeEvent) {
      const startShort = activeSeason?.start_date ? this.formatShortDateWithDay(activeSeason.start_date) : '開催日';
      this.typeMessage(`【開催準備中】${startShort}スタート！\n酒場を巡って サインを集めよう！`);
    } else if (!isCouponUsable && couponStartDateStr) {
      const startShort = this.formatShortDateWithDay(couponStartDateStr);
      if (unlockedTierCount > 0) {
        this.typeMessage(`特典解放済み！クーポンの利用は\n${startShort} からスタートです！`);
      } else {
        this.typeMessage(`サインを集めて 特典を解放しよう！\nクーポンは ${startShort} から使えます！`);
      }
    } else if (hasAvailableCoupons) {
      this.typeMessage('酒場クーポンが つかえるぞ！\n達成ランクを えらんで お店で使おう！');
    } else if (hasAllUsedCoupons) {
      this.typeMessage('クーポンは すべて利用済みです！\nひきつづき 酒場巡りを楽しもう！');
    } else {
      this.typeMessage('サインが集まったら 運営店へ！\n達成QR読取で 特典が解放されるぞ！');
    }

    // 特典・クーポン統合カードのレンダリング
    // 全利用済みクーポン（グッズ除外）をランクごとにスマートに割り当て
    const allUsedCoupons = userCoupons.filter(c => c.reward_type !== 'goods' && c.status === 'used' && c.store_id);
    const tierCouponMap = new Map();
    rewardTiers.forEach(t => tierCouponMap.set(Number(t.id), []));

    const unassignedCoupons = [];
    allUsedCoupons.forEach(c => {
      const tId = Number(c.reward_tier_id);
      if (tId && tierCouponMap.has(tId)) {
        tierCouponMap.get(tId).push(c);
      } else {
        unassignedCoupons.push(c);
      }
    });

    const couponTiers = rewardTiers.filter(t => t.reward_type !== 'goods');
    let unassignedIdx = 0;
    for (const t of couponTiers) {
      const assigned = tierCouponMap.get(Number(t.id));
      const limit = Number(t.selectable_count) || 0;
      while (assigned && assigned.length < limit && unassignedIdx < unassignedCoupons.length) {
        assigned.push(unassignedCoupons[unassignedIdx]);
        unassignedIdx++;
      }
    }
    if (unassignedIdx < unassignedCoupons.length && couponTiers.length > 0) {
      const lastTierId = Number(couponTiers[couponTiers.length - 1].id);
      const lastAssigned = tierCouponMap.get(lastTierId);
      if (lastAssigned) {
        while (unassignedIdx < unassignedCoupons.length) {
          lastAssigned.push(unassignedCoupons[unassignedIdx]);
          unassignedIdx++;
        }
      }
    }

    // 合計の獲得クーポン回数と利用可能残数を計算
    let totalEarnedSlots = 0;
    let totalUsedSlots = 0;

    // 1. クーポン型特典データ構築＆縦1列コマンドHTML
    const couponTiersList = rewardTiers.filter(t => t.reward_type !== 'goods');
    const enrichedCouponTiers = couponTiersList.map(tier => {
      const isAll = Boolean(tier.is_all_stores || /全店|全軒|全件/.test(tier.title || ''));
      const isReached = userCoupons.some(c => Number(c.reward_tier_id) === Number(tier.id));
      const maxCount = Number(tier.selectable_count) || 0;
      const usedCoupons = tierCouponMap.get(Number(tier.id)) || [];
      const usedCount = usedCoupons.length;
      const remainCount = Math.max(0, maxCount - usedCount);
      const isAllUsed = isReached && remainCount === 0;

      if (isReached) {
        totalEarnedSlots += maxCount;
        totalUsedSlots += usedCount;
      }

      const historyList = usedCoupons.map(c => {
        const st = stores.find(s => s.id === c.store_id) || c.stores || {};
        const storeName = st.name || c.store_id || '酒場';
        const usedTimeStr = c.used_at ? new Date(c.used_at).toLocaleDateString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '利用済';
        return { storeName, usedAt: usedTimeStr };
      });

      return {
        ...tier,
        isAll,
        isReached,
        maxCount,
        usedCount,
        remainCount,
        isAllUsed,
        conditionText: isAll ? '全店舗ハシゴ達成' : `${tier.required_visits}軒ハシゴ達成`,
        descText: tier.description || `お好きな対象酒場 ${maxCount}軒で使える酒場クーポン`,
        historyList
      };
    });

    const couponsCmdHtml = (enrichedCouponTiers.length > 0) ? enrichedCouponTiers.map(tier => {
      let badgeHtml = '';
      let btnClass = 'dq-cmd-btn';
      let disabledAttr = '';

      if (tier.isAllUsed) {
        badgeHtml = `<span class="store-status-badge status-locked">利用済</span>`;
        btnClass = 'dq-cmd-btn is-done';
        disabledAttr = 'disabled';
      } else if (tier.isReached) {
        if (isExpired) {
          badgeHtml = `<span class="store-status-badge status-locked">期限終了</span>`;
        } else if (!isCouponUsable) {
          badgeHtml = `<span class="store-status-badge status-open">開始前 (${tier.remainCount}/${tier.maxCount})</span>`;
          btnClass = 'dq-cmd-btn cmd-accent';
        } else {
          badgeHtml = `<span class="store-status-badge status-open">利用可能 (残${tier.remainCount}/${tier.maxCount})</span>`;
          btnClass = 'dq-cmd-btn cmd-accent';
        }
      } else {
        badgeHtml = `<span class="store-status-badge status-locked">未達成 (${tier.isAll ? '全店舗' : `${tier.required_visits}軒`})</span>`;
      }

      return `
        <button type="button" class="${btnClass} btn-quest-coupon-cmd" data-tier-id="${tier.id}" ${disabledAttr}>
          <span class="cmd-text">${this.escapeHtml(tier.title)}</span>
          ${badgeHtml}
        </button>
      `;
    }).join('') : '<div style="padding:12px; text-align:center; color:var(--text-dim); font-size:13px;">クーポン特典はありません</div>';

    // 2. グッズ記念品型特典データ構築＆縦1列コマンドHTML
    const goodsTiersList = rewardTiers.filter(t => t.reward_type === 'goods');
    const goodsCounts = window.questApi?.goodsRedemptionCounts || {};
    const enrichedGoodsTiers = goodsTiersList.map(tier => {
      const isAll = Boolean(tier.is_all_stores || /全店|全軒|全件/.test(tier.title || ''));
      const goodsCoupons = userCoupons.filter(c => c.reward_type === 'goods' && (Number(c.reward_tier_id) === Number(tier.id) || c.goods_name === tier.goods_name || c.goods_name === tier.title));
      const usedGoodsCoupon = goodsCoupons.find(c => c.status === 'used');
      const activeGoodsCoupon = goodsCoupons.find(c => c.status !== 'used');
      const goodsCoupon = usedGoodsCoupon || activeGoodsCoupon || goodsCoupons[0];
      const isReached = Boolean(goodsCoupon);
      const isUsed = Boolean(usedGoodsCoupon) || goodsCoupon?.status === 'used';

      const usedTotal = Number(goodsCounts[tier.id] || goodsCounts[tier.goods_name] || 0);
      const stockLimit = (tier.stock_limit !== undefined && tier.stock_limit !== null && tier.stock_limit !== '') ? Number(tier.stock_limit) : null;
      const isStockOut = Boolean(tier.is_stock_out) || (stockLimit !== null && stockLimit > 0 && usedTotal >= stockLimit);
      const redeemedAt = isUsed ? new Date(goodsCoupon?.used_at || goodsCoupon?.acquired_at || Date.now()).toLocaleString('ja-JP') : null;

      return {
        ...tier,
        isAll,
        isReached,
        isUsed,
        isStockOut,
        stockLimit,
        redeemedAt,
        conditionText: isAll ? '全店舗ハシゴ達成' : `${tier.required_visits}軒ハシゴ達成`,
        goodsName: tier.goods_name || tier.title || '記念品',
        location: tier.exchange_location || '',
        notice: tier.exchange_notice || ''
      };
    });

    const goodsCmdHtml = (enrichedGoodsTiers.length > 0) ? enrichedGoodsTiers.map(tier => {
      let badgeHtml = '';
      let btnClass = 'dq-cmd-btn';
      let disabledAttr = '';

      if (tier.isUsed) {
        badgeHtml = `<span class="store-status-badge status-locked">受取済</span>`;
        btnClass = 'dq-cmd-btn is-done';
        disabledAttr = 'disabled';
      } else if (tier.isStockOut) {
        badgeHtml = `<span class="store-status-badge status-locked">配布終了</span>`;
        btnClass = 'dq-cmd-btn is-done';
        disabledAttr = 'disabled';
      } else if (tier.isReached) {
        badgeHtml = `<span class="store-status-badge status-open">引換可能</span>`;
        btnClass = 'dq-cmd-btn cmd-accent';
      } else {
        badgeHtml = `<span class="store-status-badge status-locked">未達成 (${tier.isAll ? '全店舗' : `${tier.required_visits}軒`})</span>`;
      }

      return `
        <button type="button" class="${btnClass} btn-quest-goods-cmd" data-tier-id="${tier.id}" ${disabledAttr}>
          <span class="cmd-text">${this.escapeHtml(tier.title)}</span>
          ${badgeHtml}
        </button>
      `;
    }).join('') : '<div style="padding:12px; text-align:center; color:var(--text-dim); font-size:13px;">記念品グッズはありません</div>';

    const remainingAvailableCoupons = Math.max(0, totalEarnedSlots - totalUsedSlots);
    this._latestEnrichedCouponTiers = enrichedCouponTiers;
    this._latestEnrichedGoodsTiers = enrichedGoodsTiers;

    container.innerHTML = `
      <div style="display:flex; flex-direction:column; gap:18px; margin-top: 10px;">
        <!-- 1. 勇者ステータスウィンドウ -->
        <div class="dq-window gold-window" style="${heroStyleVars}">
          <div class="dq-title-plate">◆ 勇者ステータス</div>
          <div class="store-card-header" style="align-items: center;">
            <div style="display:flex; align-items:center; gap:10px; min-width:0;">
              <img src="${this.escapeHtml(user.pictureUrl || 'assets/banner.png')}" alt="Avatar" class="dq-hero-avatar" onerror="this.src='assets/banner.png';">
              <div class="store-card-title" style="font-size:17px;">${this.escapeHtml(user.displayName || '酔いどれ勇者')}</div>
            </div>
            <span class="dq-hero-lv-badge">Lv.${this.escapeHtml(String(heroLv))}</span>
          </div>

          <table class="dq-info-table">
            <tr>
              <th style="vertical-align: middle;">称号</th>
              <td style="vertical-align: middle;">
                ${heroTitle
                  ? `<span class="dq-hero-title-pill"><span class="title-pill-icon">👑</span><span class="title-pill-text">${this.escapeHtml(heroTitle)}</span></span>`
                  : `<span style="color:${safeHeroColor}; font-weight:normal;">（称号未獲得）</span>`}
              </td>
            </tr>
            <tr>
              <th>クーポン</th>
              <td>
                ${remainingAvailableCoupons > 0
                  ? `<strong style="color:var(--text-yellow); font-size:15px;">残り ${remainingAvailableCoupons} 軒分</strong> <span style="font-size:12px; color:var(--text-dim);">（全${totalEarnedSlots}枠中 ${totalUsedSlots}軒利用済）</span>`
                  : (unlockedTierCount > 0 ? '<span style="color:var(--text-dim);">全利用済み</span>' : '<span style="color:var(--text-dim);">未解放</span>')}
              </td>
            </tr>
          </table>
        </div>

        <!-- 2. ハシゴ達成・酒場クーポン（コマンド選択式 ➔ サブウィンドウ展開） -->
        <div class="dq-window gold-window">
          <div class="dq-title-plate">◆ ハシゴ達成・酒場クーポン</div>
          <div style="background:#000000; border:1px dashed var(--border-gold); border-radius:4px; padding:8px 10px; margin-bottom:10px; font-size:12px; line-height:1.5;">
            <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:6px;">
              <span style="color:var(--text-yellow); font-weight:bold;">利用期間：${this.escapeHtml(couponPeriodText || 'シーズン開催設定を参照')}</span>
              ${isExpired
                ? `<span class="store-status-badge status-locked">期間終了</span>`
                : (!isCouponUsable
                  ? `<span class="store-status-badge status-locked">終了後利用可</span>`
                  : `<span class="store-status-badge status-open">現在利用可能</span>`)}
            </div>
            <div style="color:var(--text-dim); margin-top:3px;">
              ※ 達成ランクを選ぶと詳細・利用画面がひらきます
            </div>
          </div>

          <div class="dq-command-list">
            ${couponsCmdHtml}
          </div>

          <div style="margin-top: 10px; padding-top: 10px; border-top: 1px dashed rgba(255,255,255,0.2);">
            <button type="button" class="dq-cmd-btn btn-open-target-stores">
              <span class="cmd-text">クーポン対象店舗一覧を見る</span>
              <span class="cmd-count">${targetStoresCount}店</span>
            </button>
          </div>
        </div>

        <!-- 3. ハシゴ達成・記念グッズ（コマンド選択式 ➔ サブウィンドウ展開） -->
        <div class="dq-window gold-window">
          <div class="dq-title-plate">◆ ハシゴ達成・記念グッズ</div>
          <div style="font-size:12px; color:var(--text-dim); margin-bottom:8px;">
            ※ 項目を選ぶと引換場所や詳細ウィンドウがひらきます
          </div>
          <div class="dq-command-list">
            ${goodsCmdHtml}
          </div>
        </div>

        <!-- 4. 特典獲得＆酒場クーポンの使い方 -->
        <div class="dq-window">
          <div class="dq-title-plate">◆ 特典獲得＆クーポンの使い方</div>
          <div style="display:flex; flex-direction:column; gap:8px; font-size:13px; line-height:1.6;">
            <div><strong style="color:var(--text-yellow);">① サインを集める：</strong><br>紙の冒険の書に、各酒場で酔いどれセット、またはお遊びゲームを攻略し、店主のサインを集めます。</div>
            <div><strong style="color:var(--text-yellow);">② 運営店でQR読取：</strong><br>運営店へ行き「達成QRコード（5軒・10軒・15軒達成等）」をスマホで読み取ります。</div>
            <div><strong style="color:var(--text-yellow);">③ 特典・クーポン解放：</strong><br>冒険の書に酒場クーポン・グッズ引換券が解放されます！</div>
          </div>
        </div>

        ${this.getFooterVersionHTML()}
      </div>
    `;

    // クーポン項目クリック ➔ サブウィンドウ展開
    container.querySelectorAll('.btn-quest-coupon-cmd:not([disabled])').forEach(btn => {
      btn.addEventListener('mouseenter', () => this.playCursorSE());
      btn.addEventListener('click', () => {
        this.playSelectSE();
        const tid = Number(btn.dataset.tierId);
        const tierObj = enrichedCouponTiers.find(t => Number(t.id) === tid);
        if (tierObj) {
          this.openQuestCascade('coupon', tierObj, seasonId);
        }
      });
    });

    // グッズ項目クリック ➔ サブウィンドウ展開
    container.querySelectorAll('.btn-quest-goods-cmd:not([disabled])').forEach(btn => {
      btn.addEventListener('mouseenter', () => this.playCursorSE());
      btn.addEventListener('click', () => {
        this.playSelectSE();
        const tid = Number(btn.dataset.tierId);
        const tierObj = enrichedGoodsTiers.find(t => Number(t.id) === tid);
        if (tierObj) {
          this.openQuestCascade('goods', tierObj, seasonId);
        }
      });
    });

    // 対象店舗一覧ボタン
    container.querySelectorAll('.btn-open-target-stores').forEach(btn => {
      btn.addEventListener('mouseenter', () => this.playCursorSE());
      btn.addEventListener('click', () => {
        this.playSelectSE();
        this.openQuestCascade('target-stores', null, seasonId);
      });
    });

    // バックグラウンドで最新データをサイレント同期（画面は即時表示したまま、裏で通信）
    this.refreshQuestBookInBackground(seasonId);
  }

  /* ------------------------------------------------------------------------
   * 冒険の書 バックグラウンド・サイレント同期
   * ------------------------------------------------------------------------ */
  async refreshQuestBookInBackground(seasonId) {
    if (!window.questApi || this._isQuestBookSyncing) return;
    this._isQuestBookSyncing = true;
    try {
      const prevCouponsSign = (window.questApi.userCoupons || []).map(c => `${c.id}:${c.status}:${c.store_id || ''}:${c.used_at || ''}`).join('|');
      const prevGoodsCountsSign = JSON.stringify(window.questApi.goodsRedemptionCounts || {});
      await Promise.all([
        window.questApi.getRewardTiers(seasonId),
        window.questApi.getUserCoupons(seasonId),
        window.questApi.getGoodsRedemptionCounts(seasonId)
      ]);
      const newCouponsSign = (window.questApi.userCoupons || []).map(c => `${c.id}:${c.status}:${c.store_id || ''}:${c.used_at || ''}`).join('|');
      const newGoodsCountsSign = JSON.stringify(window.questApi.goodsRedemptionCounts || {});
      // ユーザーがまだ冒険の書画面を表示していて、データに変更があった場合のみ再描画
      if (this.currentView === 'quest-book' && (prevCouponsSign !== newCouponsSign || prevGoodsCountsSign !== newGoodsCountsSign)) {
        const container = document.getElementById('view-container');
        if (container) {
          this.renderQuestBookView(container);
        }
      }
    } catch (e) {
      console.warn('QuestBook background sync skipped:', e);
    } finally {
      this._isQuestBookSyncing = false;
    }
  }

  /* ------------------------------------------------------------------------
   * 冒険の書 カスケード（多段重なり）サブウィンドウ制御
   * ------------------------------------------------------------------------ */
  openQuestCascade(type, tierObj = null, seasonId = null) {
    const targetSeasonId = seasonId || window.questApi?.currentSeason?.id || 2;
    this.cascadeState = null;
    this.questCascadeState = {
      type,
      tier: tierObj,
      seasonId: targetSeasonId,
      step: 1,
      searchQuery: ''
    };

    this.renderQuestCascadeStage();
  }

  renderQuestCascadeStage() {
    const overlay = document.getElementById('cascade-overlay');
    const stage = document.getElementById('cascade-stage');
    if (!overlay || !stage || !this.questCascadeState) return;

    overlay.classList.remove('hidden');
    const q = this.questCascadeState;
    const targetSeasonId = q.seasonId || window.questApi?.currentSeason?.id || 2;
    const allSeasonStores = this.getStores(targetSeasonId) || [];
    const targetStores = allSeasonStores.filter(s => s.is_participating !== false && s.isCouponTarget !== false);
    const activeSeason = window.questApi?.currentSeason || {};
    const info = activeSeason.statusInfo;
    const isExpired = info ? info.isExpired : false;
    const isCouponUsable = info ? info.isCouponUsable : true;
    const couponStartDateStr = info?.couponStartDateStr || '';
    const couponStartFormatted = couponStartDateStr ? this.formatShortDateWithDay(couponStartDateStr) : '';

    // 1. クーポン対象店舗一覧サブウィンドウ
    if (q.type === 'target-stores') {
      const renderTargetStoreButtons = (keyword = '') => {
        let list = targetStores;
        if (keyword.trim()) {
          const kw = keyword.toLowerCase().trim();
          list = list.filter(s =>
            (s.name || '').toLowerCase().includes(kw) ||
            (s.area || '').toLowerCase().includes(kw) ||
            (s.category || '').toLowerCase().includes(kw)
          );
        }
        if (list.length === 0) {
          return `<div style="padding:16px; text-align:center; color:var(--text-dim); font-size:13px;">該当するクーポン対象店が見つかりません</div>`;
        }
        return list.map(s => `
          <button type="button" class="dq-cmd-btn btn-target-store-jump" data-store-id="${this.escapeHtml(s.id)}">
            <span class="cmd-text">${this.escapeHtml(s.name)}</span>
            <span class="cmd-count">${this.escapeHtml(s.area || '')}</span>
          </button>
        `).join('');
      };

      stage.innerHTML = `
        <div class="dq-stack-crumb">
          <span>▶</span>
          <span>クーポン対象店舗一覧</span>
        </div>
        <div class="dq-window gold-window dq-subwindow-step1">
          <div class="dq-title-plate">◆ クーポンが使える酒場</div>
          <div style="font-size:12px; color:var(--text-dim); margin-bottom:8px;">
            ※ 1つの酒場につきシーズン中1回クーポンを使えます（全${targetStores.length}店舗）
          </div>
          <div style="margin-bottom:8px;">
            <input type="text" id="quest-target-search-input" placeholder="酒場名・エリア・ジャンルで検索..." style="width:100%; box-sizing:border-box; padding:7px 10px; background:#000000; border:1px solid var(--border-gold); color:#ffffff; border-radius:4px; font-size:12px; font-family:inherit;" />
          </div>
          <div class="dq-sub-grid" id="quest-target-stores-grid" style="max-height: 46vh; overflow-y: auto; padding-right: 2px;">
            ${renderTargetStoreButtons()}
          </div>
          <button type="button" class="dq-cancel-btn" id="btn-quest-back-step1">◀ もどる</button>
        </div>
      `;

      const gridEl = document.getElementById('quest-target-stores-grid');
      const searchInput = document.getElementById('quest-target-search-input');

      const bindJumpButtons = () => {
        if (!gridEl) return;
        gridEl.querySelectorAll('.btn-target-store-jump').forEach(btn => {
          btn.addEventListener('mouseenter', () => this.playCursorSE());
          btn.addEventListener('click', () => {
            this.playSelectSE();
            const sid = btn.dataset.storeId;
            const store = allSeasonStores.find(s => String(s.id) === String(sid));
            if (store) {
              this.closeCascade();
              this.navigateTo('detail', { store });
            }
          });
        });
      };

      bindJumpButtons();

      if (searchInput && gridEl) {
        searchInput.addEventListener('input', () => {
          gridEl.innerHTML = renderTargetStoreButtons(searchInput.value);
          bindJumpButtons();
        });
      }

      const backBtn = document.getElementById('btn-quest-back-step1');
      if (backBtn) backBtn.addEventListener('click', () => this.stepBackCascade());
      return;
    }

    // 2. 酒場クーポン詳細（Step1） ➔ 酒場選択（Step2）
    if (q.type === 'coupon' && q.tier) {
      const tier = q.tier;
      const hasStep2 = (q.step === 2);

      const historyHtml = (tier.historyList && tier.historyList.length > 0) ? `
        <div class="dq-simple-subbox" style="margin-top:8px;">
          <div class="dq-simple-subbox-head">
            <span class="dq-simple-label">◆ クーポン利用履歴</span>
          </div>
          <div style="display:flex; flex-direction:column; gap:4px; margin-top:4px;">
            ${tier.historyList.map(h => `
              <div style="display:flex; justify-content:space-between; font-size:12.5px;">
                <span>・${this.escapeHtml(h.storeName)}</span>
                <span style="color:var(--text-dim);">${this.escapeHtml(h.usedAt)}</span>
              </div>
            `).join('')}
          </div>
        </div>
      ` : '';

      let actionBtnHtml = '';
      if (tier.isReached && tier.remainCount > 0) {
        if (isExpired) {
          actionBtnHtml = `
            <div style="margin-top:10px; padding:8px 10px; background:#000000; border:1px dashed var(--border-white); border-radius:4px; font-size:12px; color:var(--text-dim); text-align:center;">
              ※ クーポンの利用期間は終了いたしました。
            </div>
          `;
        } else if (!isCouponUsable) {
          actionBtnHtml = `
            <div style="margin-top:10px; padding:8px 10px; background:#000000; border:1px dashed var(--border-gold); border-radius:4px; font-size:12px; color:var(--text-yellow); text-align:center;">
              ※ イベント終了後に利用可能（${this.escapeHtml(couponStartFormatted || '開催終了後')}〜）
            </div>
          `;
        } else {
          actionBtnHtml = `
            <div style="margin-top:10px;">
              <button type="button" class="dq-cmd-btn cmd-accent" id="btn-quest-go-step2">
                <span class="cmd-text">酒場を選んでクーポンを使う</span>
                <span class="cmd-count">残${tier.remainCount}軒</span>
              </button>
            </div>
          `;
        }
      } else if (!tier.isReached) {
        actionBtnHtml = `
          <div style="margin-top:10px; padding:8px 10px; background:#000000; border:1px dashed var(--border-white); border-radius:4px; font-size:12px; color:var(--text-dim);">
            🔒 紙の冒険の書にサインを集め、運営店の達成QRを読み取ると解放されます。
          </div>
        `;
      }

      // Step2: どの酒場で使う？（縦1列コマンド選択 ➔ 即座に完了演出へ）
      let step2Html = '';
      const userCoupons = (window.questApi && window.questApi.userCoupons) || [];
      const usedStoreIds = new Set(
        userCoupons
          .filter(c => c.reward_type !== 'goods' && c.status === 'used' && c.store_id && (!c.season_id || Number(c.season_id) === Number(targetSeasonId)))
          .map(c => String(c.store_id))
      );

      const renderUseStoreButtons = (keyword = '') => {
        let list = targetStores;
        if (keyword.trim()) {
          const kw = keyword.toLowerCase().trim();
          list = list.filter(s =>
            (s.name || '').toLowerCase().includes(kw) ||
            (s.area || '').toLowerCase().includes(kw) ||
            (s.category || '').toLowerCase().includes(kw)
          );
        }
        if (list.length === 0) {
          return `<div style="padding:16px; text-align:center; color:var(--text-dim); font-size:13px;">該当する酒場が見つかりません</div>`;
        }
        return list.map(st => {
          const isUsedStore = usedStoreIds.has(String(st.id));
          if (isUsedStore) {
            return `
              <button type="button" class="dq-cmd-btn" disabled>
                <span class="cmd-text">${this.escapeHtml(st.name)}</span>
                <span class="cmd-count" style="color:var(--text-dim);">利用済</span>
              </button>
            `;
          }
          return `
            <button type="button" class="dq-cmd-btn cmd-accent btn-use-coupon-at-store" data-store-id="${this.escapeHtml(st.id)}">
              <span class="cmd-text">${this.escapeHtml(st.name)}</span>
              <span class="cmd-count" style="color:var(--text-yellow);">つかう</span>
            </button>
          `;
        }).join('');
      };

      if (hasStep2) {
        step2Html = `
          <div class="dq-window gold-window dq-subwindow-step2">
            <div class="dq-title-plate">◆ どの酒場で つかう？</div>
            <div style="font-size:12px; color:var(--text-yellow); font-weight:bold; margin-bottom:6px; text-align:center;">
              選択中：【${this.escapeHtml(tier.title)}】
            </div>
            <div style="font-size:11.5px; color:var(--text-dim); margin-bottom:8px; text-align:center;">
              ※ 同一酒場での利用はシーズン中1回限りです
            </div>
            <div style="margin-bottom:8px;">
              <input type="text" id="quest-use-store-search-input" placeholder="酒場名・エリアで検索..." style="width:100%; box-sizing:border-box; padding:7px 10px; background:#000000; border:1px solid var(--border-gold); color:#ffffff; border-radius:4px; font-size:12px; font-family:inherit;" />
            </div>
            <div class="dq-sub-grid" id="quest-use-stores-grid" style="max-height: 44vh; overflow-y: auto; padding-right: 2px;">
              ${renderUseStoreButtons()}
            </div>
            <button type="button" class="dq-cancel-btn" id="btn-quest-back-step2">◀ もどる</button>
          </div>
        `;
      }

      stage.innerHTML = `
        <div class="dq-stack-crumb">
          <span>▶</span>
          <span>ハシゴ達成・酒場クーポン</span>
        </div>

        <!-- Step1: クーポン詳細ウィンドウ -->
        <div class="dq-window gold-window dq-subwindow-step1 ${hasStep2 ? 'is-behind' : ''}">
          <div class="dq-title-plate">◆ 酒場クーポンの詳細</div>
          <div class="store-card-header">
            <div class="store-card-title">${this.escapeHtml(tier.title)}</div>
          </div>
          <table class="dq-info-table">
            <tr>
              <th>解放条件</th>
              <td><strong style="color:var(--text-yellow);">${this.escapeHtml(tier.conditionText)}</strong></td>
            </tr>
            <tr>
              <th>特典内容</th>
              <td>${this.escapeHtml(tier.descText)}</td>
            </tr>
          </table>
          ${historyHtml}
          ${actionBtnHtml}
          <button type="button" class="dq-cancel-btn" id="btn-quest-back-step1">◀ もどる</button>
        </div>

        <!-- Step2: 酒場選択ウィンドウ -->
        ${step2Html}
      `;

      const goStep2Btn = document.getElementById('btn-quest-go-step2');
      if (goStep2Btn) {
        goStep2Btn.addEventListener('mouseenter', () => this.playCursorSE());
        goStep2Btn.addEventListener('click', () => {
          this.playSelectSE();
          const availableCount = targetStores.filter(s => !usedStoreIds.has(String(s.id))).length;
          if (availableCount === 0) {
            alert('すべての対象店舗でクーポンをご利用済みです！');
            return;
          }
          this.questCascadeState.step = 2;
          this.renderQuestCascadeStage();
        });
      }

      const useGridEl = document.getElementById('quest-use-stores-grid');
      const useSearchInput = document.getElementById('quest-use-store-search-input');

      const bindUseStoreButtons = () => {
        if (!useGridEl) return;
        useGridEl.querySelectorAll('.btn-use-coupon-at-store').forEach(btn => {
          btn.addEventListener('mouseenter', () => this.playCursorSE());
          btn.addEventListener('click', async () => {
            this.playSelectSE();
            const sid = btn.dataset.storeId;
            const st = targetStores.find(s => String(s.id) === String(sid));
            if (!st) return;

            useGridEl.querySelectorAll('.btn-use-coupon-at-store').forEach(b => { b.disabled = true; });
            const countEl = btn.querySelector('.cmd-count');
            if (countEl) countEl.textContent = '処理中...';

            try {
              const res = await window.questApi.redeemCouponForStore(tier.id, st.id, targetSeasonId);
              if (res && res.success) {
                this.closeCascade();
                this._suppressNextTypeMessage = true;
                this.render();
                this.showRedeemCompleteModal('coupon', {
                  title: tier.title,
                  targetName: st.name
                });
              } else {
                alert((res && res.message) || 'クーポン利用処理に失敗しました。');
                useGridEl.querySelectorAll('.btn-use-coupon-at-store').forEach(b => { b.disabled = false; });
                if (countEl) countEl.textContent = 'つかう';
              }
            } catch (err) {
              console.error('Redeem coupon error:', err);
              alert('通信エラーが発生しました。');
              useGridEl.querySelectorAll('.btn-use-coupon-at-store').forEach(b => { b.disabled = false; });
              if (countEl) countEl.textContent = 'つかう';
            }
          });
        });
      };

      bindUseStoreButtons();

      if (useSearchInput && useGridEl) {
        useSearchInput.addEventListener('input', () => {
          useGridEl.innerHTML = renderUseStoreButtons(useSearchInput.value);
          bindUseStoreButtons();
        });
      }

      const back1 = document.getElementById('btn-quest-back-step1');
      if (back1) back1.addEventListener('click', () => this.stepBackCascade());
      const behindQuestStep1 = stage.querySelector('.dq-subwindow-step1.is-behind');
      if (behindQuestStep1) {
        behindQuestStep1.addEventListener('click', (e) => {
          if (!e.target.closest('button')) {
            this.stepBackCascade();
          }
        });
      }
      const back2 = document.getElementById('btn-quest-back-step2');
      if (back2) back2.addEventListener('click', () => this.stepBackCascade());
      return;
    }

    // 3. 記念グッズ詳細（Step1 ➔ 受け取りボタン押下で完了演出へ）
    if (q.type === 'goods' && q.tier) {
      const tier = q.tier;

      let actionHtml = '';
      if (tier.isReached && !tier.isUsed && !tier.isStockOut) {
        actionHtml = `
          ${tier.notice ? `<div style="margin-top:8px; font-size:12px; color:var(--text-yellow);">※ ${this.escapeHtml(tier.notice)}</div>` : ''}
          <div style="margin-top:10px;">
            <button type="button" class="dq-cmd-btn cmd-accent" id="btn-quest-claim-goods">
              <span class="cmd-text">記念品を受け取る</span>
              <span class="cmd-count">引換</span>
            </button>
          </div>
        `;
      } else if (!tier.isReached) {
        actionHtml = `
          <div style="margin-top:10px; padding:8px 10px; background:#000000; border:1px dashed var(--border-white); border-radius:4px; font-size:12px; color:var(--text-dim);">
            🔒 条件を達成して運営店の達成QRを読み取ると引換可能になります。
          </div>
        `;
      }

      stage.innerHTML = `
        <div class="dq-stack-crumb">
          <span>▶</span>
          <span>ハシゴ達成・記念グッズ</span>
        </div>

        <div class="dq-window gold-window dq-subwindow-step1">
          <div class="dq-title-plate">◆ 記念グッズの詳細</div>
          <div class="store-card-header">
            <div class="store-card-title">${this.escapeHtml(tier.title)}</div>
          </div>
          <table class="dq-info-table">
            <tr>
              <th>解放条件</th>
              <td><strong style="color:var(--text-yellow);">${this.escapeHtml(tier.conditionText)}</strong></td>
            </tr>
            <tr>
              <th>記念品</th>
              <td><strong>${this.escapeHtml(tier.goodsName)}</strong></td>
            </tr>
            ${tier.stockLimit ? `
              <tr>
                <th>限定数</th>
                <td><span style="color:var(--text-yellow);">先着${this.escapeHtml(String(tier.stockLimit))}名様限定</span></td>
              </tr>
            ` : ''}
            ${tier.location ? `
              <tr>
                <th>引換場所</th>
                <td>${this.escapeHtml(tier.location)}</td>
              </tr>
            ` : ''}
          </table>
          ${actionHtml}
          <button type="button" class="dq-cancel-btn" id="btn-quest-back-step1">◀ もどる</button>
        </div>
      `;

      const claimBtn = document.getElementById('btn-quest-claim-goods');
      if (claimBtn) {
        claimBtn.addEventListener('mouseenter', () => this.playCursorSE());
        claimBtn.addEventListener('click', async () => {
          this.playSelectSE();
          claimBtn.disabled = true;
          const countEl = claimBtn.querySelector('.cmd-count');
          if (countEl) countEl.textContent = '処理中...';

          try {
            // 引換直前の最新在庫・停止状態チェック
            try {
              const [freshCounts, freshTiers] = await Promise.all([
                window.questApi.getGoodsRedemptionCounts(targetSeasonId),
                window.questApi.getRewardTiers(targetSeasonId)
              ]);
              const latestTier = (freshTiers || []).find(t => Number(t.id) === Number(tier.id)) || tier;
              const latestStockLimit = (latestTier.stock_limit !== undefined && latestTier.stock_limit !== null && latestTier.stock_limit !== '') ? Number(latestTier.stock_limit) : null;
              const freshUsed = Number(freshCounts?.[tier.id] || freshCounts?.[latestTier.goods_name] || freshCounts?.[tier.goods_name] || 0);
              if (Boolean(latestTier.is_stock_out) || (latestStockLimit !== null && latestStockLimit > 0 && freshUsed >= latestStockLimit)) {
                alert('申し訳ありません。規定数量に達したため、直前に配布終了となりました。');
                this.closeCascade();
                this.render();
                return;
              }
            } catch (e) {
              console.warn('Goods stock check error on redeem:', e);
            }

            // 既存の未受取クーポンを探す、無ければ自動発行
            const userCoupons = await window.questApi.getUserCoupons(targetSeasonId);
            let goodsCoupon = userCoupons.find(c => c.reward_type === 'goods' && c.status !== 'used' && (Number(c.reward_tier_id) === Number(tier.id) || c.goods_name === tier.goods_name || c.goods_name === tier.title));

            if (!goodsCoupon) {
              const claimRes = await window.questApi.claimGoodsReward(tier.id, targetSeasonId);
              if (claimRes && claimRes.success && claimRes.coupon) {
                goodsCoupon = claimRes.coupon;
              } else {
                const updatedCoupons = await window.questApi.getUserCoupons(targetSeasonId);
                goodsCoupon = updatedCoupons.find(c => c.reward_type === 'goods' && c.status !== 'used' && (Number(c.reward_tier_id) === Number(tier.id) || c.goods_name === tier.goods_name || c.goods_name === tier.title))
                  || updatedCoupons.find(c => c.reward_type === 'goods' && (Number(c.reward_tier_id) === Number(tier.id) || c.goods_name === tier.goods_name || c.goods_name === tier.title));
              }
            }

            const couponId = goodsCoupon?.id;
            let redeemRes = { success: false };
            if (couponId) {
              redeemRes = await window.questApi.redeemCoupon(couponId, null, targetSeasonId);
            } else {
              redeemRes = { success: false, message: '引換券の発行に失敗しました。' };
            }

            if (redeemRes && redeemRes.success) {
              this.closeCascade();
              this._suppressNextTypeMessage = true;
              this.render();
              this.showRedeemCompleteModal('goods', {
                title: tier.title,
                targetName: tier.goodsName
              });
            } else {
              alert((redeemRes && redeemRes.message) || '記念品の引換処理に失敗しました。');
              claimBtn.disabled = false;
              if (countEl) countEl.textContent = '引換';
            }
          } catch (err) {
            console.error('Claim goods error:', err);
            alert('通信エラーが発生しました。');
            claimBtn.disabled = false;
            if (countEl) countEl.textContent = '引換';
          }
        });
      }

      const back1 = document.getElementById('btn-quest-back-step1');
      if (back1) back1.addEventListener('click', () => this.stepBackCascade());
    }
  }

  /* ------------------------------------------------------------------------
   * 🎖️ クーポン使用・記念品受取完了 ドラクエ風演出ウィンドウ
   * ------------------------------------------------------------------------ */
  showRedeemCompleteModal(type, info) {
    const existing = document.getElementById('redeem-complete-modal');
    if (existing) existing.remove();

    const overlay = document.createElement('div');
    overlay.className = 'rpg-modal-overlay';
    overlay.id = 'redeem-complete-modal';

    const isCoupon = (type === 'coupon');
    const plateTitle = isCoupon ? '◆ クーポン使用完了' : '◆ 記念品受取完了';
    const userName = (window.questApi?.currentUser?.displayName) || '酔いどれ勇者';

    const lines = isCoupon
      ? [
          { text: `${userName}は 酒場クーポンを つかった！`, cls: 'highlight' },
          { text: `【${info.targetName}】での クーポン利用が 完了しました！`, cls: 'tier' }
        ]
      : [
          { text: `${userName}は 『${info.targetName}』を うけとった！`, cls: 'highlight' },
          { text: `【${info.title}】の 引き換えが 完了しました！`, cls: 'tier' }
        ];

    overlay.innerHTML = `
      <div class="dq-window gold-window" style="max-width:380px; width:92%; text-align:center;">
        <div class="dq-title-plate">${plateTitle}</div>

        <div class="store-card-header" style="align-items:center;">
          <div class="store-card-title" style="font-size:16px;">${this.escapeHtml(info.targetName)}</div>
        </div>

        <!-- ドラクエ風「ドンッ！」消印スタンプ演出 -->
        <div class="dq-stamp-box">
          <div class="dq-stamp-img" role="img" aria-label="USED"></div>
        </div>

        <!-- ドラクエ風メッセージログ -->
        <div id="dq-redeem-log" class="dq-message-box" style="height:96px; min-height:96px; max-height:96px;"></div>

        <div class="dq-command-list" style="margin-top:14px;">
          <button type="button" class="dq-cmd-btn cmd-accent" id="btn-redeem-complete-close">
            <span class="cmd-text">確認して冒険の書へもどる</span>
          </button>
        </div>
      </div>
    `;

    document.body.appendChild(overlay);

    // 消印スタンプ音 ＋ ファンファーレ再生
    this.playStampSE();
    setTimeout(() => {
      this.playFanfareSE();
    }, 180);

    // 1文字ずつタイピング表示
    const logEl = document.getElementById('dq-redeem-log');
    let lIdx = 0;
    let cIdx = 0;
    let curLine = null;
    let timer = null;
    let finished = false;

    const showAll = () => {
      if (finished) return;
      if (timer) clearTimeout(timer);
      finished = true;
      if (logEl) {
        logEl.innerHTML = lines.map(l => `<div class="dq-message-line ${l.cls}">${this.escapeHtml(l.text)}</div>`).join('');
      }
    };

    const stepChar = () => {
      if (finished || !logEl) return;
      if (lIdx >= lines.length) {
        finished = true;
        return;
      }
      const line = lines[lIdx];
      if (cIdx === 0) {
        curLine = document.createElement('div');
        curLine.className = `dq-message-line ${line.cls}`;
        logEl.appendChild(curLine);
      }
      if (cIdx < line.text.length) {
        curLine.textContent += line.text.charAt(cIdx);
        cIdx++;
        if (cIdx % 2 === 0) this.playTone(420 + Math.random() * 60, 0.015, 'sine');
        timer = setTimeout(stepChar, 28);
      } else {
        lIdx++;
        cIdx = 0;
        timer = setTimeout(stepChar, 220);
      }
    };

    timer = setTimeout(stepChar, 220);

    const closeBtn = document.getElementById('btn-redeem-complete-close');
    if (closeBtn) {
      closeBtn.addEventListener('mouseenter', () => this.playCursorSE());
      closeBtn.addEventListener('click', () => {
        if (timer) clearTimeout(timer);
        this.playSelectSE();
        overlay.remove();
        const rawTarget = String(info.targetName || '');
        const shortTarget = rawTarget.length > 16 ? rawTarget.slice(0, 15) + '…' : rawTarget;
        this.typeMessage(`【${shortTarget}】の 記録を\n冒険の書に かきこんだ！`, true);
      });
    }

    overlay.addEventListener('click', (e) => {
      if (!finished && e.target !== closeBtn && (!closeBtn || !closeBtn.contains(e.target))) {
        showAll();
      }
    });
  }

  // 下位互換ラッパー（既存呼び出し箇所からのフォールバック）
  openCouponTargetStoresModal() {
    this.openQuestCascade('target-stores');
  }

  openStoreSelectForCoupon(tier, seasonId = null) {
    const enriched = (this._latestEnrichedCouponTiers || []).find(t => Number(t.id) === Number(tier?.id)) || tier;
    this.openQuestCascade('coupon', enriched, seasonId);
    if (this.questCascadeState) {
      this.questCascadeState.step = 2;
      this.renderQuestCascadeStage();
    }
  }

  openGoodsRedeemModal(tier, seasonId = null) {
    const enriched = (this._latestEnrichedGoodsTiers || []).find(t => Number(t.id) === Number(tier?.id)) || tier;
    this.openQuestCascade('goods', enriched, seasonId);
  }

  openRedeemModal(coupon) {
    if (!coupon) return;
    const isGoods = coupon.reward_type === 'goods';
    const tierId = Number(coupon.reward_tier_id);
    if (isGoods) {
      const tier = (this._latestEnrichedGoodsTiers || window.questApi?.rewardTiers || []).find(t => Number(t.id) === tierId);
      if (tier) this.openGoodsRedeemModal(tier, coupon.season_id);
    } else {
      const tier = (this._latestEnrichedCouponTiers || window.questApi?.rewardTiers || []).find(t => Number(t.id) === tierId);
      if (tier) this.openStoreSelectForCoupon(tier, coupon.season_id);
    }
  }

  /* ------------------------------------------------------------------------
   * アプリ内蔵 QRコードスキャナーモーダル（運営店舗のマイルストーン達成QR専用）
   * ------------------------------------------------------------------------ */
  openQrScannerModal() {
    this.playSelectSE();

    // 既存モーダルがあれば削除
    const existingModal = document.getElementById('qr-scanner-modal');
    if (existingModal) existingModal.remove();

    // テストモード判定 (config.js の設定または URLパラメータ ?test=true / ?debug=true)
    const isTestMode = Boolean(window.APP_CONFIG?.testMode || /[?&](?:test|debug)=true/i.test(window.location.search));

    let testControlsHtml = '';
    if (isTestMode) {
      const tiers = (window.questApi?.rewardTiers && window.questApi.rewardTiers.length > 0)
        ? [...window.questApi.rewardTiers].sort((a, b) => Number(a.required_visits || 0) - Number(b.required_visits || 0))
        : [];

      const tierButtonsHtml = tiers.length > 0
        ? `<div class="dq-command-list" style="margin-bottom:8px;">
            ${tiers.map((tier) => {
              const visits = Number(tier.required_visits || 0);
              const isAll = Boolean(tier.is_all_stores || /全店|全軒|全件/.test(tier.title || ''));
              const label = isAll ? `全軒制覇達成QRを読取` : `${visits}軒達成QRを読取`;
              return `
                <button type="button" class="dq-cmd-btn cmd-accent qr-modal-test-tier-btn" data-tier-id="${tier.id}">
                  <span class="cmd-text">${this.escapeHtml(label)}</span>
                  <span class="cmd-count">TEST</span>
                </button>
              `;
            }).join('')}
          </div>`
        : `<div style="font-size:11px; color:var(--text-dim); text-align:center; padding:6px 0; margin-bottom:8px;">特典ランクが未設定です</div>`;

      testControlsHtml = `
        <div style="background:#000000; border:1px dashed var(--border-gold); border-radius:4px; padding:10px; margin-top:6px; text-align:left;">
          <div style="font-size:12px; color:var(--text-yellow); font-weight:bold; margin-bottom:8px;">◆ テスト用シミュレーション</div>
          ${tierButtonsHtml}
          <button type="button" id="qr-modal-reset-user-btn" class="dq-cmd-btn cmd-back" style="width:100%;">
            <span class="cmd-text">自身の実績（来店・特典消込）を初期化</span>
          </button>
        </div>
      `;
    }

    const overlay = document.createElement('div');
    overlay.className = 'rpg-modal-overlay';
    overlay.id = 'qr-scanner-modal';

    overlay.innerHTML = `
      <div class="dq-window gold-window" style="max-width:380px; width:92%; text-align:center;">
        <div class="dq-title-plate">◆ 達成QRコード読取</div>

        <div style="font-size:13px; color:var(--text-yellow); font-weight:bold; margin-bottom:10px; line-height:1.5;">
          運営店に設置された「達成QRコード」を<br>枠内にうつしてください
        </div>

        <div class="dq-qr-box" id="qr-scanner-view-box">
          <div id="qr-reader"></div>
          <div class="dq-qr-reticle"></div>
        </div>

        <div id="qr-scanner-status-text" style="font-size:13px; color:#ffffff; margin-bottom:10px; min-height:18px;">
          カメラを起動中...
        </div>

        ${testControlsHtml}

        <button type="button" id="qr-modal-cancel-btn" class="dq-cancel-btn">◀ もどる</button>
      </div>
    `;

    document.body.appendChild(overlay);

    let html5QrCode = null;
    let isScanned = false;

    const stopCamera = async () => {
      if (html5QrCode) {
        try {
          if (html5QrCode.isScanning) {
            await html5QrCode.stop();
          }
          await html5QrCode.clear();
        } catch (err) {
          console.warn('QRスキャナー停止時エラー:', err);
        }
        html5QrCode = null;
      }
    };

    const closeModal = async () => {
      this.playBackSE();
      await stopCamera();
      overlay.remove();
    };

    const cancelBtn = document.getElementById('qr-modal-cancel-btn');
    if (cancelBtn) cancelBtn.addEventListener('click', closeModal);
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) closeModal();
    });

    // テストモード用イベントハンドラ
    if (isTestMode) {
      overlay.querySelectorAll('.qr-modal-test-tier-btn').forEach(btn => {
        btn.addEventListener('mouseenter', () => this.playCursorSE());
        btn.addEventListener('click', async () => {
          const tierId = btn.getAttribute('data-tier-id');
          if (!tierId) return;
          this.playSelectSE();
          overlay.querySelectorAll('.qr-modal-test-tier-btn').forEach(b => { b.disabled = true; });
          const countEl = btn.querySelector('.cmd-count');
          if (countEl) countEl.textContent = '読込中...';

          // 冒険の書の一瞬表示を防止し、ダイレクトに宝箱モーダルを表示
          await this.handleClaimMilestoneTier(tierId, async () => {
            await stopCamera();
            overlay.remove();
          });
        });
      });

      const btnReset = overlay.querySelector('#qr-modal-reset-user-btn');
      if (btnReset) {
        btnReset.addEventListener('click', async () => {
          if (!confirm('⚠️ 【テスト機能】\nあなた自身の来店履歴と獲得特典・消込履歴を初期化（リセット）します。\n※LINEアカウント（ユーザー情報）は保持されます。\n\n本当にリセットしますか？')) {
            return;
          }
          btnReset.disabled = true;
          const textEl = btnReset.querySelector('.cmd-text');
          if (textEl) textEl.textContent = 'リセット中...';
          try {
            const res = await (window.questApi?.resetVisitsAndCoupons ? window.questApi.resetVisitsAndCoupons() : window.questApi?.resetUserVisitsAndCouponsForTest?.());
            if (res && res.success === false) {
              alert('初期化に失敗しました: ' + (res.message || '通信エラー'));
            } else {
              this.playBackSE();
              await closeModal();
              alert('✅ 実績データ（来店履歴・獲得特典・消込）を初期化しました。');
              await this.render();
            }
          } catch (err) {
            console.error('Reset error:', err);
            alert('初期化中にエラーが発生しました: ' + (err.message || '不明なエラー'));
          } finally {
            if (btnReset) {
              btnReset.disabled = false;
              if (textEl) textEl.textContent = '自身の実績（来店・特典消込）を初期化';
            }
          }
        });
      }
    }

    // スキャナーの初期化
    const initScanner = async () => {
      const statusEl = document.getElementById('qr-scanner-status-text');
      if (typeof Html5Qrcode === 'undefined') {
        if (statusEl) statusEl.textContent = 'スキャナーライブラリをロードできませんでした';
        return;
      }

      try {
        html5QrCode = new Html5Qrcode('qr-reader');
        const config = {
          fps: 10,
          qrbox: { width: 200, height: 200 },
          aspectRatio: 1.0
        };

        const onScanSuccess = async (decodedText) => {
          if (isScanned) return;
          isScanned = true;

          this.playSelectSE();
          const claimTierId = extractClaimTierParam(decodedText);

          if (claimTierId) {
            await this.handleClaimMilestoneTier(claimTierId, async () => {
              await stopCamera();
              overlay.remove();
            });
          } else {
            await stopCamera();
            overlay.remove();
            alert(`読み取ったQRコードの内容:\n${decodedText}\n\n⚠️ 有効な達成QRコードではありません。\n運営店に設置されたハシゴ達成QRコードを読み取ってください。`);
          }
        };

        // 背面カメラ(facingMode: "environment")を優先起動
        await html5QrCode.start(
          { facingMode: 'environment' },
          config,
          onScanSuccess,
          () => {} // フレーム毎のエラーは無視
        );

        if (statusEl) statusEl.textContent = 'QRコードを スキャンしています...';
      } catch (err) {
        console.warn('カメラ起動エラー:', err);
        if (statusEl) {
          statusEl.innerHTML = `<span style="color:var(--text-dim);">※ カメラへのアクセスが許可されていないか、利用できません。</span>`;
        }
      }
    };

    // DOM描画完了後にスキャナー初期化
    setTimeout(initScanner, 200);
  }

  /* ------------------------------------------------------------------------
   * 🏆 マイルストーン達成特典カスケード付与処理 (運営店QRコードスキャン時)
   * ------------------------------------------------------------------------ */
  async handleClaimMilestoneTier(tierId, onBeforeShowModal) {
    if (!tierId) return;

    // スタート画面オーバーレイを確実に非表示
    const overlay = document.getElementById('start-overlay');
    if (overlay) {
      overlay.style.display = 'none';
    }
    this.isStarted = true;

    try {
      const activeSeasonId = window.questApi?.currentSeason?.id || 2;
      const res = await window.questApi.claimRewardTierCascade(tierId, activeSeasonId);

      // QRモーダルの終了処理等があれば、宝箱モーダル表示直前に実行
      if (typeof onBeforeShowModal === 'function') {
        await onBeforeShowModal();
      }

      // 同期ローダーをスムーズに非表示
      const syncLoader = document.getElementById('qr-claim-sync-loader');
      if (syncLoader) {
        syncLoader.style.opacity = '0';
        setTimeout(() => {
          syncLoader.style.display = 'none';
        }, 300);
      }

      if (res.success) {
        if (res.alreadyClaimed) {
          this.playCursorSE();
          this.showAlreadyClaimedMilestoneModal(res);
        } else {
          // 🎉 秘宝の宝箱発見モーダルをダイレクトに表示（タップで効果音アンロック＆ドラクエ風レベルアップ演出へ移行）
          this.showTreasureBoxOpenPrompt(res);
        }
      } else {
        alert(res.message || '特典の獲得処理に失敗しました。');
      }
    } catch (err) {
      if (typeof onBeforeShowModal === 'function') {
        try { await onBeforeShowModal(); } catch (e) {}
      }
      console.error('Milestone claim error:', err);
      alert('エラーが発生しました: ' + err.message);
    }
  }

  /* ------------------------------------------------------------------------
   * 🎁 秘宝の宝箱 タップ開封演出モーダル (AudioContextアンロック＆演出トリガー)
   * ------------------------------------------------------------------------ */
  showTreasureBoxOpenPrompt(res = {}) {
    // 既存モーダルがあれば削除
    const existing = document.getElementById('treasure-box-prompt-modal');
    if (existing) existing.remove();

    const overlay = document.createElement('div');
    overlay.className = 'rpg-modal-overlay treasure-open-overlay';
    overlay.id = 'treasure-box-prompt-modal';

    overlay.innerHTML = `
      <div class="dq-window gold-window" id="treasure-window-content" style="max-width:360px; width:92%; text-align:center;">
        <div class="dq-title-plate">◆ お宝発見</div>

        <div class="store-card-header" style="justify-content:center;">
          <div class="store-card-title" style="font-size:18px;">宝箱を みつけた！</div>
        </div>

        <div id="treasure-box-click-target" style="max-width:128px; margin:16px auto; cursor:pointer;">
          <img src="assets/treasure_box.png" alt="宝箱" style="width:100%; max-width:128px; object-fit:contain; display:block; margin:0 auto; filter:drop-shadow(0 4px 14px rgba(248, 225, 108, 0.45));" onerror="this.src='assets/banner.png';">
        </div>

        <div style="font-size:13px; color:#ffffff; margin-bottom:14px;">
          目の前に 宝箱が あらわれた！
        </div>

        <div class="dq-command-list">
          <button type="button" class="dq-cmd-btn cmd-accent" id="treasure-open-btn">
            <span class="cmd-text">宝箱をあける</span>
            <span class="cmd-count">OPEN</span>
          </button>
        </div>
      </div>
    `;

    document.body.appendChild(overlay);

    let isOpened = false;
    const triggerOpen = () => {
      if (isOpened) return;
      isOpened = true;

      // ユーザーのタップによりAudioContextの再生制限を確実に解除
      if (!this.audioCtx) {
        const AudioContext = window.AudioContext || window.webkitAudioContext;
        if (AudioContext) {
          this.audioCtx = new AudioContext();
        }
      }
      if (this.audioCtx && this.audioCtx.state === 'suspended') {
        this.audioCtx.resume();
      }

      // 宝箱タップ時は効果音（ファンファーレはモーダル側で1回のみ再生して重複防止）
      this.playSelectSE();

      // 開封演出（スムーズな拡大フェード）
      const windowContent = document.getElementById('treasure-window-content');
      if (windowContent) {
        windowContent.style.transition = 'transform 0.3s ease, opacity 0.3s ease';
        windowContent.style.transform = 'scale(1.04)';
        windowContent.style.opacity = '0';
      }

      // モーダルを削除し、詳細アンロック演出モーダルを表示
      setTimeout(() => {
        overlay.remove();
        this.showMilestoneUnlockModal(res);
      }, 300);
    };

    const clickTarget = document.getElementById('treasure-box-click-target');
    const openBtn = document.getElementById('treasure-open-btn');
    if (clickTarget) clickTarget.addEventListener('click', triggerOpen);
    if (openBtn) openBtn.addEventListener('click', triggerOpen);
  }

  /* ------------------------------------------------------------------------
   * 🌟 ドラクエ風 マイルストーン達成＆特典アンロック演出モーダル
   * ------------------------------------------------------------------------ */
  showMilestoneUnlockModal(res = {}) {
    const { claimedTiers, totalAddedSlots } = res;

    const overlay = document.createElement('div');
    overlay.className = 'rpg-modal-overlay';
    overlay.id = 'milestone-unlock-modal';

    const user = window.questApi?.currentUser || { displayName: '勇者', pictureUrl: 'assets/banner.png' };
    const avatarUrl = user.pictureUrl || 'assets/banner.png';
    const displayName = this.escapeHtml ? this.escapeHtml(user.displayName || '勇者') : (user.displayName || '勇者');

    // 獲得後の解放段階数からレベル・称号を計算
    const activeSeasonId = window.questApi?.currentSeason?.id || 2;
    const userCoupons = (window.questApi && window.questApi.userCoupons) ? window.questApi.userCoupons : [];
    const rewardTiers = (window.questApi && window.questApi.rewardTiers && window.questApi.rewardTiers.length > 0)
      ? window.questApi.rewardTiers.filter(t => Number(t.season_id) === Number(activeSeasonId))
      : [];
    const unlockedTiers = rewardTiers.filter(t => userCoupons.some(c => Number(c.reward_tier_id) === Number(t.id) || (t.reward_type === 'goods' && (c.goods_name === t.goods_name || c.goods_name === t.title))));
    const heroData = this.getHeroTitleForTierCount(unlockedTiers);

    const newlyClaimedTitleTier = [...(claimedTiers || [])].reverse().find(t => t.hero_title && typeof t.hero_title === 'string' && t.hero_title.trim() !== '');
    const latestClaimedTier = (claimedTiers && claimedTiers.length > 0) ? claimedTiers[claimedTiers.length - 1] : null;
    const activeBadgeColor = this.normalizeBadgeColor(
      newlyClaimedTitleTier?.badge_color || latestClaimedTier?.badge_color || heroData.badge_color,
      '#facc15'
    );
    const activeGlow = this.hexToRgba(activeBadgeColor, 0.45);
    const activeGlowInner = this.hexToRgba(activeBadgeColor, 0.2);
    const modalStyleVars = `--hero-color:${activeBadgeColor}; --hero-glow:${activeGlow}; --hero-glow-inner:${activeGlowInner};`;

    // メッセージテキスト配列の構築（称号は「手に入れた」＋バッジカラー強調、達成特典は「受け取った」に統一）
    const lines = [
      { text: `${displayName} は レベルが ${heroData.level} に あがった！`, cls: 'highlight' }
    ];

    if (newlyClaimedTitleTier) {
      const titleColor = this.normalizeBadgeColor(newlyClaimedTitleTier.badge_color || activeBadgeColor, '#facc15');
      lines.push({
        text: `称号 【${newlyClaimedTitleTier.hero_title.trim()}】 を 手に入れた！`,
        cls: 'highlight',
        color: titleColor
      });
    }

    if (claimedTiers && claimedTiers.length > 0) {
      claimedTiers.forEach(t => {
        const isGoods = t.reward_type === 'goods';
        const name = isGoods ? `『${t.goods_name || t.title}』` : `酒場クーポン ${t.selectable_count ?? 0}軒分`;
        const reqPrefix = (t.is_all_stores || /全店|全軒|全件/.test(t.title || '')) ? '全軒達成' : `${t.required_visits}軒達成`;
        lines.push({
          text: `${reqPrefix}: ${name} を 受け取った！`,
          cls: 'tier'
        });
      });
    }

    if (totalAddedSlots > 0) {
      lines.push({
        text: `酒場クーポンが 合計 +${totalAddedSlots}軒分 ふえた！`,
        cls: 'bonus'
      });
    }

    overlay.innerHTML = `
      <canvas id="milestone-confetti-canvas" style="position:fixed; top:0; left:0; width:100vw; height:100vh; pointer-events:none; z-index:20005;"></canvas>
      <div class="dq-window gold-window" id="levelup-modal-window" style="max-width:400px; width:94%; text-align:center; ${modalStyleVars} box-shadow: 0 0 24px ${activeGlow}, 0 8px 24px rgba(0, 0, 0, 0.85);">
        <div class="dq-title-plate">◆ レベルアップ＆お宝ゲット</div>

        <!-- ドラクエ風ステータスヘッダー（左右両端接合の二重線・バッジカラー連動） -->
        <div class="store-card-header" style="align-items:center; margin-bottom:10px;">
          <div style="display:flex; align-items:center; gap:10px; min-width:0;">
            <img src="${this.escapeHtml(avatarUrl)}" alt="${displayName}" class="dq-hero-avatar" onerror="this.src='assets/banner.png';">
            <div class="store-card-title" style="font-size:16px; text-align:left;">${displayName}</div>
          </div>
          <span class="dq-hero-lv-badge">Lv.${this.escapeHtml(String(heroData.level))}</span>
        </div>

        ${heroData.title ? `
          <div class="dq-hero-title-pill is-levelup">
            <span class="title-pill-icon">👑</span>
            <span class="title-pill-text">称号：${this.escapeHtml(heroData.title)}</span>
          </div>
        ` : `
          <div style="font-size:13px; color:var(--text-dim); margin-bottom:10px; text-align:left;">
            称号：（称号なし）
          </div>
        `}

        <!-- ドラクエ風メッセージログボックス -->
        <div id="dq-levelup-msg-box" class="dq-message-box"></div>

        <!-- 冒険の書へ進むボタン -->
        <div class="dq-command-list" style="margin-top:12px;">
          <button type="button" id="milestone-modal-close-btn" class="dq-cmd-btn cmd-accent">
            <span class="cmd-text">冒険の書をひらく</span>
          </button>
        </div>
      </div>
    `;

    document.body.appendChild(overlay);

    const msgBox = document.getElementById('dq-levelup-msg-box');
    const closeBtn = document.getElementById('milestone-modal-close-btn');

    let lineIdx = 0;
    let charIdx = 0;
    let currentLineEl = null;
    let typeTimer = null;
    let isFinished = false;

    const getLineStyleAttr = (l) => {
      if (!l || !l.color) return '';
      const glow = this.hexToRgba(l.color, 0.55);
      return ` style="color:${l.color}; font-weight:bold; text-shadow:0 0 8px ${glow}, 1px 1px 0 #000;"`;
    };

    // 一括全文表示（スキップ）関数
    const renderFullText = () => {
      if (isFinished) return;
      if (typeTimer) clearTimeout(typeTimer);
      isFinished = true;
      if (msgBox) {
        msgBox.innerHTML = lines.map(l => `<div class="dq-message-line ${l.cls}"${getLineStyleAttr(l)}>${this.escapeHtml(l.text)}</div>`).join('');
        msgBox.scrollTop = msgBox.scrollHeight;
      }
    };

    // 自動文字送りタイピング関数
    const typeNextChar = () => {
      if (isFinished || !msgBox) return;
      if (lineIdx >= lines.length) {
        isFinished = true;
        return;
      }

      const line = lines[lineIdx];
      if (charIdx === 0) {
        currentLineEl = document.createElement('div');
        currentLineEl.className = `dq-message-line ${line.cls}`;
        if (line.color) {
          currentLineEl.style.color = line.color;
          currentLineEl.style.fontWeight = 'bold';
          currentLineEl.style.textShadow = `0 0 8px ${this.hexToRgba(line.color, 0.55)}, 1px 1px 0 #000`;
        }
        msgBox.appendChild(currentLineEl);
      }

      if (charIdx < line.text.length) {
        currentLineEl.textContent += line.text.charAt(charIdx);
        charIdx++;
        if (charIdx % 2 === 0 && this.soundEnabled && this.audioCtx) {
          this.playTone(430 + Math.random() * 60, 0.015, 'sine');
        }
        msgBox.scrollTop = msgBox.scrollHeight;
        typeTimer = setTimeout(typeNextChar, 30);
      } else {
        lineIdx++;
        charIdx = 0;
        typeTimer = setTimeout(typeNextChar, 240);
      }
    };

    // 初回文字送り開始
    typeTimer = setTimeout(typeNextChar, 120);

    // モーダルクローズ共通ヘルパー
    const closeModal = () => {
      if (typeTimer) clearTimeout(typeTimer);
      if (this._milestoneFireworksCleanup) {
        this._milestoneFireworksCleanup();
        this._milestoneFireworksCleanup = null;
      }
      this.playSelectSE();
      overlay.remove();
      this.navigateTo('quest-book');
    };

    // モーダル内タップでスキップ
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) {
        closeModal();
        return;
      }
      if (!isFinished && e.target !== closeBtn && (!closeBtn || !closeBtn.contains(e.target))) {
        renderFullText();
      }
    });

    // 決定ボタン押下時
    if (closeBtn) {
      closeBtn.addEventListener('mouseenter', () => this.playCursorSE());
      closeBtn.addEventListener('click', () => {
        closeModal();
      });
    }

    // レベルアップファンファーレSE再生 & 打ち上げ花火パーティクル生成（達成ランクのバッジカラー連動）
    this.playLevelUpSE();
    setTimeout(() => {
      this._milestoneFireworksCleanup = this.launchLevelUpFireworks('milestone-confetti-canvas', activeBadgeColor);
    }, 100);
  }

  /* ------------------------------------------------------------------------
   * 🎆 レベルアップ祝賀 打ち上げ花火＆祝彩スパーク エフェクト (HTML5 Canvas)
   * ------------------------------------------------------------------------ */
  launchLevelUpFireworks(canvasId = 'milestone-confetti-canvas', themeColor = null) {
    const canvas = document.getElementById(canvasId);
    if (!canvas) return null;

    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    let animId = null;
    let spawnTimer = null;
    let isRunning = true;

    // 高解像度ディスプレイ対応（Retina）
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const resize = () => {
      if (!canvas || !canvas.parentElement) return;
      canvas.width = window.innerWidth * dpr;
      canvas.height = window.innerHeight * dpr;
      if (ctx.resetTransform) {
        ctx.resetTransform();
      } else {
        ctx.setTransform(1, 0, 0, 1, 0, 0);
      }
      ctx.scale(dpr, dpr);
    };
    resize();
    window.addEventListener('resize', resize);

    // 祝宴カラーパレット（金・紅・紫・空・緑・橙・純白＋達成ランクテーマカラー）
    const PALETTES = [
      ['#ffd700', '#ffeb3b', '#fff59d', '#ffffff'], // ゴールドラッシュ
      ['#ff3366', '#ff758c', '#ff8da1', '#ffffff'], // ルビークリムゾン
      ['#00e5ff', '#80d8ff', '#e0f7fa', '#ffffff'], // ダイヤシアン
      ['#a855f7', '#c084fc', '#e9d5ff', '#ffffff'], // アメジストバイオレット
      ['#00ff88', '#69f0ae', '#b9f6ca', '#ffffff'], // エメラルドスター
      ['#ff9100', '#ffab40', '#ffe082', '#ffffff']  // トパーズオレンジ
    ];
    const themePalette = themeColor
      ? [this.normalizeBadgeColor(themeColor), '#ffffff', '#ffd700', this.normalizeBadgeColor(themeColor)]
      : null;
    if (themePalette) {
      PALETTES.unshift(themePalette);
    }

    const rockets = [];
    const particles = [];

    // ロケット弾クラス
    class Rocket {
      constructor(startX, startY, targetX, targetY, colors) {
        this.x = startX;
        this.y = startY;
        this.startX = startX;
        this.startY = startY;
        this.targetX = targetX;
        this.targetY = targetY;
        this.colors = colors;
        this.distanceToTarget = Math.hypot(targetX - startX, targetY - startY);
        this.distanceTraveled = 0;
        this.angle = Math.atan2(targetY - startY, targetX - startX);
        this.speed = 10 + Math.random() * 4;
        this.history = [];
        this.dead = false;
      }

      update() {
        this.history.push({ x: this.x, y: this.y });
        if (this.history.length > 4) this.history.shift();

        const vx = Math.cos(this.angle) * this.speed;
        const vy = Math.sin(this.angle) * this.speed;
        this.x += vx;
        this.y += vy;
        this.distanceTraveled = Math.hypot(this.x - this.startX, this.y - this.startY);

        if (this.distanceTraveled >= this.distanceToTarget || this.y <= this.targetY) {
          this.dead = true;
          this.explode();
        }
      }

      explode() {
        const count = 55 + Math.floor(Math.random() * 25);
        for (let i = 0; i < count; i++) {
          particles.push(new Particle(this.targetX, this.targetY, this.colors));
        }
      }

      draw(c) {
        c.save();
        c.beginPath();
        if (this.history.length > 0) {
          c.moveTo(this.history[0].x, this.history[0].y);
          for (let i = 1; i < this.history.length; i++) {
            c.lineTo(this.history[i].x, this.history[i].y);
          }
          c.strokeStyle = '#ffd700';
          c.lineWidth = 2.5;
          c.stroke();
        }
        c.beginPath();
        c.arc(this.x, this.y, 2.5, 0, Math.PI * 2);
        c.fillStyle = '#ffffff';
        c.shadowColor = '#ffd700';
        c.shadowBlur = 8;
        c.fill();
        c.restore();
      }
    }

    // 炸裂スパーク・火花クラス
    class Particle {
      constructor(x, y, colors) {
        this.x = x;
        this.y = y;
        this.colors = colors;
        this.color = colors[Math.floor(Math.random() * colors.length)];
        const angle = Math.random() * Math.PI * 2;
        const speed = Math.pow(Math.random(), 0.7) * 7.5 + 1.2;
        this.vx = Math.cos(angle) * speed;
        this.vy = Math.sin(angle) * speed;
        this.friction = 0.955;
        this.gravity = 0.085;
        this.alpha = 1;
        this.decay = 0.012 + Math.random() * 0.014;
        this.size = 1.8 + Math.random() * 2.2;
        this.history = [];
        this.flicker = Math.random() > 0.3;
      }

      update() {
        this.history.push({ x: this.x, y: this.y });
        if (this.history.length > 3) this.history.shift();

        this.vx *= this.friction;
        this.vy *= this.friction;
        this.vy += this.gravity;
        this.x += this.vx;
        this.y += this.vy;
        this.alpha -= this.decay;
      }

      draw(c) {
        if (this.alpha <= 0) return;
        c.save();
        c.globalAlpha = this.flicker && Math.random() < 0.2 ? this.alpha * 0.4 : this.alpha;

        if (this.history.length > 1) {
          c.beginPath();
          c.moveTo(this.history[0].x, this.history[0].y);
          for (let i = 1; i < this.history.length; i++) {
            c.lineTo(this.history[i].x, this.history[i].y);
          }
          c.strokeStyle = this.color;
          c.lineWidth = this.size;
          c.lineCap = 'round';
          c.stroke();
        }

        c.beginPath();
        c.arc(this.x, this.y, this.size, 0, Math.PI * 2);
        c.fillStyle = this.color;
        c.shadowColor = this.color;
        c.shadowBlur = 6;
        c.fill();
        c.restore();
      }
    }

    // 花火打ち上げトリガー関数
    const launchRocket = (startX, targetX, targetY, colors) => {
      const sx = startX ?? (window.innerWidth * (0.2 + Math.random() * 0.6));
      const sy = window.innerHeight + 10;
      const tx = targetX ?? (window.innerWidth * (0.15 + Math.random() * 0.7));
      const ty = targetY ?? (window.innerHeight * (0.12 + Math.random() * 0.32));
      const pal = colors || PALETTES[Math.floor(Math.random() * PALETTES.length)];
      rockets.push(new Rocket(sx, sy, tx, ty, pal));
    };

    // 開幕直後の3連速射花火（左右・中央で祝宴を演出）
    setTimeout(() => {
      if (!isRunning) return;
      launchRocket(window.innerWidth * 0.25, window.innerWidth * 0.25, window.innerHeight * 0.22, PALETTES[0]);
      launchRocket(window.innerWidth * 0.75, window.innerWidth * 0.75, window.innerHeight * 0.20, PALETTES[1]);
      setTimeout(() => {
        if (!isRunning) return;
        launchRocket(window.innerWidth * 0.5, window.innerWidth * 0.5, window.innerHeight * 0.16, PALETTES[2]);
      }, 200);
    }, 60);

    // 継続的な時間差打ち上げループ（モーダル展開中）
    const scheduleNextRocket = () => {
      if (!isRunning) return;
      const delay = 450 + Math.random() * 550;
      spawnTimer = setTimeout(() => {
        if (!isRunning) return;
        launchRocket();
        if (Math.random() < 0.35) {
          // たまにダブル打ち上げ
          setTimeout(() => {
            if (isRunning) launchRocket();
          }, 120);
        }
        scheduleNextRocket();
      }, delay);
    };
    scheduleNextRocket();

    // 描画メインループ
    const loop = () => {
      if (!isRunning) return;
      const w = window.innerWidth;
      const h = window.innerHeight;

      // 前フレームの残像を残しつつ滑らかにクリア
      ctx.clearRect(0, 0, w, h);

      // ロケット更新＆描画
      for (let i = rockets.length - 1; i >= 0; i--) {
        const r = rockets[i];
        r.update();
        r.draw(ctx);
        if (r.dead) {
          rockets.splice(i, 1);
        }
      }

      // パーティクル更新＆描画
      for (let i = particles.length - 1; i >= 0; i--) {
        const p = particles[i];
        p.update();
        p.draw(ctx);
        if (p.alpha <= 0) {
          particles.splice(i, 1);
        }
      }

      animId = requestAnimationFrame(loop);
    };

    loop();

    // クリーンアップ関数
    const cleanup = () => {
      isRunning = false;
      if (animId) cancelAnimationFrame(animId);
      if (spawnTimer) clearTimeout(spawnTimer);
      window.removeEventListener('resize', resize);
      ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
    };

    return cleanup;
  }

  // 下位互換エイリアス
  launchLevelUpConfetti(canvasId) {
    return this.launchLevelUpFireworks(canvasId);
  }

  /* ------------------------------------------------------------------------
   * ⚠️ 既に獲得済みのマイルストーン達成モーダル
   * ------------------------------------------------------------------------ */
  showAlreadyClaimedMilestoneModal(res = {}) {
    const targetTier = res.targetTier;
    const tierTitle = targetTier?.title || 'このマイルストーン特典';

    const overlay = document.createElement('div');
    overlay.className = 'rpg-modal-overlay';
    overlay.id = 'milestone-already-claimed-modal';

    overlay.innerHTML = `
      <div class="dq-window gold-window" style="max-width:380px; width:92%; text-align:center;">
        <div class="dq-title-plate">◆ 特典獲得確認</div>
        <div class="store-card-header" style="justify-content:center;">
          <div class="store-card-title" style="font-size:16px;">獲得済みです</div>
        </div>
        <div class="dq-message-box" style="height:auto; min-height:76px; max-height:none; margin-bottom:12px;">
          <div class="dq-message-line highlight">【${this.escapeHtml(tierTitle)}】は すでに 獲得済みです！</div>
          <div class="dq-message-line">クーポンや特典は 冒険の書から つかえます。</div>
        </div>
        <button type="button" id="btn-already-claimed-close" class="dq-cancel-btn">◀ 冒険の書へもどる</button>
      </div>
    `;

    document.body.appendChild(overlay);

    const closeBtn = document.getElementById('btn-already-claimed-close');
    if (closeBtn) {
      closeBtn.addEventListener('click', () => {
        this.playBackSE();
        overlay.remove();
        this.navigateTo('quest-book');
      });
    }
  }

  /* ------------------------------------------------------------------------
   * 3.7 店舗一覧 (スマホ版ドラクエ風 シンプル一覧表示)
   * ------------------------------------------------------------------------ */
  renderStoresView(container) {
    let filtered = this.getStores().filter(store => {
      if (this.filters.organizer && !store.isOrganizer) return false;
      if (this.filters.area !== 'ALL' && !this.matchesArea(store, this.filters.area)) return false;
      if (this.filters.category !== 'ALL' && store.category !== this.filters.category) return false;
      if (this.filters.style !== 'ALL' && store.style !== this.filters.style) return false;
      if (this.filters.type !== 'ALL' && store.type !== this.filters.type) return false;
      if (this.filters.takeout === 'YES' && !store.isTakeout) return false;
      if (this.filters.date && this.filters.date !== 'ALL') {
        const availDates = this.getStoreAvailableDates(store);
        if (!availDates.includes(this.filters.date)) return false;
      }
      if (this.filters.openToday && !store.isOpenToday) return false;
      if (this.filters.quest && !store.isQuestActive) return false;
      if (this.filters.searchQuery) {
        const q = this.filters.searchQuery.toLowerCase().trim();
        return (store.name || '').toLowerCase().includes(q) ||
               (store.catchphrase || '').toLowerCase().includes(q);
      }
      return true;
    });

    filtered.sort((a, b) => String(a.id).localeCompare(String(b.id), 'ja', { numeric: true }));

    // 選択条件に応じた上部メッセージ表示（3行固定枠に収まる文字数に最適化）
    const info = window.questApi?.currentSeason?.statusInfo;
    const isCouponPhase = Boolean(info?.isCouponUsable);
    const activeConds = [];
    if (this.filters.date && this.filters.date !== 'ALL') activeConds.push(`${this.formatShortDateWithDay(this.filters.date)}提供`);
    if (this.filters.area !== 'ALL') activeConds.push(this.getAreaDisplayLabel(this.filters.area));
    if (this.filters.category !== 'ALL') activeConds.push(this.filters.category);
    if (this.filters.style !== 'ALL') activeConds.push(this.filters.style);
    if (this.filters.type !== 'ALL') activeConds.push(this.filters.type);
    if (this.filters.openToday) activeConds.push(isCouponPhase ? 'クーポン利用可' : '対応中');
    if (this.filters.quest) activeConds.push('お遊びゲーム');
    if (this.filters.takeout === 'YES') activeConds.push('テイクアウトOK');
    if (this.filters.organizer) activeConds.push('運営店');

    if (this.filters.organizer && activeConds.length === 1) {
      if (filtered.length === 0) {
        this.typeMessage('条件に一致する 運営店が\nみつかりませんでした。');
      } else {
        this.typeMessage(`達成QR・グッズ交換ができる\n運営店が ${filtered.length}軒 みつかった！`);
      }
    } else if (this.filters.openToday && info?.isBeforeEvent) {
      this.typeMessage('【開催準備中】イベント開始前のため\n現在対応中の酒場は ありません。');
    } else if (this.filters.openToday && info?.isExpired) {
      this.typeMessage('イベントとクーポンの利用期間は\nすべて終了いたしました。');
    } else if (activeConds.length > 0) {
      const rawCond = activeConds.join('・');
      const shortCond = rawCond.length > 16 ? rawCond.slice(0, 15) + '…' : rawCond;
      if (filtered.length === 0) {
        this.typeMessage(`【${shortCond}】に一致する\n酒場は みつかりませんでした。`);
      } else {
        this.typeMessage(`【${shortCond}】の酒場が\n${filtered.length}軒 みつかったぞ！`);
      }
    } else {
      this.typeMessage(`大正区の酒場が 全${filtered.length}軒 集結！\n気になる酒場を タップして調べよう！`);
    }

    const cardsHtml = filtered.length > 0 ? filtered.map(store => {
      const statusBadge = this.getStoreStatusBadge(store);
      const availDates = this.getStoreAvailableDates(store);
      const isOneDayOnly = availDates.length === 1;
      const oneDayShortLabel = isOneDayOnly ? (this.formatShortDateWithDay(availDates[0]) || availDates[0]) : '';

      const cp = (store.catchphrase || '').trim();
      const displayCp = cp ? ((cp.startsWith('「') && cp.endsWith('」')) ? cp : `「${cp}」`) : '';

      const hasSet = Boolean(store.yoidoreSet && store.yoidoreSet.title);
      const setPriceObj = hasSet ? formatPriceDisplay(store.yoidoreSet.price, false) : null;

      const hasQuest = Boolean(store.isQuestActive && store.quest && (store.quest.title || store.quest.content) && store.quest.title !== '？？？？？');
      const questPriceObj = hasQuest ? formatPriceDisplay(store.quest.price, true) : null;

      return `
        <div class="dq-store-card" data-id="${this.escapeHtml(store.id)}">
          <!-- 1. 店名（ウィンドウ左右端まで接合した二重下線）＆営業ステータス -->
          <div class="store-card-header">
            <div class="store-card-title">${this.escapeHtml(store.name)}</div>
            <span class="store-status-badge ${statusBadge.badgeClass}">${statusBadge.text}</span>
          </div>

          <!-- 2. キャッチコピー -->
          ${displayCp ? `<div class="store-catch">${this.escapeHtml(displayCp)}</div>` : ''}

          <!-- 3. 酔いどれセット -->
          ${hasSet ? `
            <div class="dq-simple-subbox">
              <div class="dq-simple-subbox-head">
                <span class="dq-simple-label">◆ 酔いどれセット</span>
                ${setPriceObj ? `
                  <span class="dq-simple-price">
                    ${this.escapeHtml(setPriceObj.text)}
                    ${!setPriceObj.hasTax ? `<span class="dq-simple-tax">(税込${store.yoidoreSet.charge === '込' ? '・チャージ料込' : ''})</span>` : ''}
                  </span>
                ` : ''}
              </div>
              <div class="dq-simple-title">${this.escapeHtml(store.yoidoreSet.title)}</div>
            </div>
          ` : ''}

          <!-- 4. お遊びゲーム -->
          ${hasQuest ? `
            <div class="dq-simple-subbox">
              <div class="dq-simple-subbox-head">
                <span class="dq-simple-label">◆ お遊びゲーム</span>
                ${(questPriceObj && !questPriceObj.isFree) ? `
                  <span class="dq-simple-price">
                    ${this.escapeHtml(questPriceObj.text)}
                    ${!questPriceObj.hasTax ? `<span class="dq-simple-tax">(税込${store.quest.charge === '込' ? '・チャージ料込' : ''})</span>` : ''}
                  </span>
                ` : `
                  <span class="dq-simple-price">
                    参加無料
                    ${store.quest.charge === '込' ? `<span class="dq-simple-tax">(チャージ料込)</span>` : ''}
                  </span>
                `}
              </div>
              <div class="dq-simple-title">${this.escapeHtml(store.quest.title || store.quest.content)}</div>
            </div>
          ` : ''}

          <!-- 5. 店舗属性タグ一覧 -->
          <div class="tag-row">
            ${isOneDayOnly ? `<span class="tag tag-red">${this.escapeHtml(oneDayShortLabel)}限定</span>` : ''}
            ${store.isOrganizer ? `<span class="tag tag-gold">運営店</span>` : ''}
            ${store.area ? `<span class="tag">${this.escapeHtml(store.area)}</span>` : ''}
            ${store.category ? `<span class="tag">${this.escapeHtml(store.category)}</span>` : ''}
            ${store.style ? `<span class="tag">${this.escapeHtml(store.style)}</span>` : ''}
            ${store.type ? `<span class="tag">${this.escapeHtml(store.type)}</span>` : ''}
            ${store.isTakeout ? `<span class="tag">${this.escapeHtml(store.takeout)}</span>` : ''}
          </div>
        </div>
      `;
    }).join('') : `
      <div class="dq-window" style="text-align:center; padding: 24px 12px; color: var(--text-dim);">
        条件に一致する酒場が みつかりませんでした。<br>
        <button type="button" class="dq-cmd-btn cmd-back" id="btn-empty-back-top" style="margin-top:12px;">
          <span class="cmd-text">案内所へもどる</span>
        </button>
      </div>
    `;

    container.innerHTML = `
      <div id="stores-card-list-container" style="display:flex; flex-direction:column; gap:14px; margin-top: 8px;">
        ${cardsHtml}
      </div>
      ${this.getFooterVersionHTML()}
    `;

    container.querySelectorAll('.dq-store-card').forEach(card => {
      card.addEventListener('mouseenter', () => this.playCursorSE());
      card.addEventListener('click', () => {
        this.playSelectSE();
        const storeId = card.dataset.id;
        const store = this.getStores().find(s => String(s.id) === String(storeId));
        if (store) {
          this.navigateTo('detail', { store });
        }
      });
    });

    const emptyBackBtn = document.getElementById('btn-empty-back-top');
    if (emptyBackBtn) {
      emptyBackBtn.addEventListener('click', () => {
        this.playBackSE();
        this.navigateTo('top');
      });
    }

    this.updateStickyFilterBar();
    this.updateHistoryFilters();
  }

  /* ------------------------------------------------------------------------
   * 3.8 酒場詳細 (スマホ版ドラクエ風 ステータス詳細ウィンドウ)
   * ------------------------------------------------------------------------ */
  renderDetailView(container) {
    const store = this.selectedStore;
    if (!store) {
      this.navigateTo('stores');
      return;
    }

    // 最新日時に基づき「どれクエ対応中」フラグを動的再計算
    store.isOpenToday = checkIsOpenToday(store);

    const activeSeason = window.questApi?.currentSeason;

    const rawStoreName = String(store.name || '');
    const shortStoreName = rawStoreName.length > 16 ? rawStoreName.slice(0, 15) + '…' : rawStoreName;

    if (store.isOrganizer) {
      this.typeMessage(`【${shortStoreName}】は 運営店です！\nQR読取・グッズ交換ができるぞ！`);
    } else {
      this.typeMessage(`【${shortStoreName}】の 詳細です。\n時間やセット内容を たしかめよう！`);
    }

    const conditions = store.conditions || {
      days: store.days,
      hours: store.hours,
      timeNotes: store.time_notes,
      limit: store.set_limit,
      special_date: store.special_date
    };

    const seasonDates = window.questApi ? window.questApi.getSeasonDateList(activeSeason) : [];
    const availDates = this.getStoreAvailableDates(store, activeSeason);
    const availSet = new Set(availDates);
    const calendarDates = seasonDates.length > 0 ? seasonDates : availDates;
    const isAllSeasonDays = seasonDates.length > 0 && availDates.length >= seasonDates.length;
    const isOneDayOnly = availDates.length === 1;
    const oneDayShortLabel = isOneDayOnly ? (this.formatShortDateWithDay(availDates[0]) || availDates[0]) : '';
    const isExcludedFromAllStores = isOneDayOnly;

    const paymentMethods = Array.isArray(store.paymentMethods) && store.paymentMethods.length > 0
      ? store.paymentMethods
      : (store.payment ? String(store.payment).split(/[,、/|]/).map(p => p.trim()).filter(Boolean) : []);

    const statusBadge = this.getStoreStatusBadge(store);
    const cp = (store.catchphrase || '').trim();
    const displayCp = cp ? ((cp.startsWith('「') && cp.endsWith('」')) ? cp : `「${cp}」`) : '';

    let directUrl = String(store.googleMapUrl || store.map_url || '').trim();
    if (!/^https?:\/\//i.test(directUrl) || directUrl.includes('google.com/maps/search')) {
      directUrl = '';
    }
    const rawQuery = store.address || (store.name ? (store.name.includes('大正') ? store.name : `大阪市大正区 ${store.name}`) : '大阪市大正区');
    const mapQuery = rawQuery.trim();
    let effectiveMapUrl = directUrl;
    if (!effectiveMapUrl && store.effectiveMapUrl && /^https?:\/\//i.test(store.effectiveMapUrl)) {
      effectiveMapUrl = store.effectiveMapUrl;
    }
    if (!effectiveMapUrl) {
      effectiveMapUrl = mapQuery ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(mapQuery)}` : 'https://www.google.com/maps';
    }
    const rawInsta = String(store.instagramUrl || store.insta_url || '').trim();
    const validInstaUrl = /^https?:\/\//i.test(rawInsta) ? rawInsta : '';

    container.innerHTML = `
      <div style="display:flex; flex-direction:column; gap:18px; margin-top: 10px;">
        <!-- 1. 酒場の基本情報ウィンドウ -->
        <div class="dq-window gold-window">
          <div class="dq-title-plate">◆ 酒場の基本情報</div>
          <div class="store-card-header">
            <div class="store-card-title" style="font-size: 18px;">${this.escapeHtml(store.name)}</div>
            <span class="store-status-badge ${statusBadge.badgeClass}">${statusBadge.text}</span>
          </div>
          ${displayCp ? `<div class="store-catch" style="margin-bottom: 10px;">${this.escapeHtml(displayCp)}</div>` : ''}

          <div class="tag-row" style="margin-top:0; padding-top:0; border-top:none; margin-bottom: 10px;">
            ${isOneDayOnly ? `<span class="tag tag-red">${this.escapeHtml(oneDayShortLabel)}限定</span>` : ''}
            ${store.isOrganizer ? `<span class="tag tag-gold">運営店</span>` : ''}
            ${store.area ? `<span class="tag">${this.escapeHtml(store.area)}</span>` : ''}
            ${store.category ? `<span class="tag">${this.escapeHtml(store.category)}</span>` : ''}
            ${store.style ? `<span class="tag">${this.escapeHtml(store.style)}</span>` : ''}
            ${store.type ? `<span class="tag">${this.escapeHtml(store.type)}</span>` : ''}
            ${store.isTakeout ? `<span class="tag">${this.escapeHtml(store.takeout)}</span>` : ''}
          </div>

          <table class="dq-info-table">
            ${store.address ? `
              <tr>
                <th>住所</th>
                <td>${this.escapeHtml(store.address)}</td>
              </tr>
            ` : ''}
            ${paymentMethods.length > 0 ? `
              <tr>
                <th>支払方法</th>
                <td>${this.escapeHtml(paymentMethods.join(' / '))}</td>
              </tr>
            ` : ''}
          </table>

          ${store.isOrganizer ? `
            <div style="margin-top: 10px; padding: 8px 10px; background: #000000; border: 1px dashed var(--border-gold); border-radius: 4px; font-size: 12px; color: var(--text-yellow); line-height: 1.5;">
              ★ 運営店：紙の冒険の書にサインが集まったら、店内の「達成QRコード」を読み取って特典解放やグッズ交換を行えます。
            </div>
          ` : ''}
        </div>

        <!-- 2. どれクエ対象時間＆提供日カレンダー -->
        <div class="dq-window">
          <div class="dq-title-plate">◆ どれクエ対象時間</div>
          ${calendarDates.length > 0 ? `
            <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:6px; margin-bottom:4px;">
              <span style="font-size:12px; color:var(--text-dim); font-weight:bold;">提供カレンダー</span>
              ${isAllSeasonDays ? `
                <span style="font-size:12px; color:var(--text-yellow); font-weight:bold;">期間中 毎日提供（全${calendarDates.length}日間）</span>
              ` : (isOneDayOnly ? `
                <span class="tag tag-red">${this.escapeHtml(oneDayShortLabel)} のみ限定提供</span>
              ` : `
                <span style="font-size:12px; color:var(--text-yellow); font-weight:bold;">指定日のみ提供（計${availDates.length}日間）</span>
              `)}
            </div>
            <div class="dq-calendar-grid">
              ${calendarDates.map(dStr => {
                const isOpenDay = availSet.has(dStr);
                const parts = String(dStr).split('T')[0].split('-');
                const m = parts.length >= 3 ? parseInt(parts[1], 10) : '';
                const d = parts.length >= 3 ? parseInt(parts[2], 10) : dStr;
                const dtObj = parts.length >= 3 ? new Date(parseInt(parts[0], 10), m - 1, d) : null;
                const dayIdx = (dtObj && !isNaN(dtObj.getTime())) ? dtObj.getDay() : -1;
                const dayNames = ['日', '月', '火', '水', '木', '金', '土'];
                const wName = dayIdx >= 0 ? dayNames[dayIdx] : '';
                const dayClass = dayIdx === 0 ? 'is-sun' : (dayIdx === 6 ? 'is-sat' : '');
                return `
                  <div class="dq-cal-cell ${isOpenDay ? 'active' : 'inactive'} ${dayClass}">
                    <div class="cal-date">${m}/${d}</div>
                    <div class="cal-day">(${wName})</div>
                  </div>
                `;
              }).join('')}
            </div>
          ` : ''}

          <table class="dq-info-table" style="margin-top: 8px;">
            ${conditions.hours ? `
              <tr>
                <th>提供時間</th>
                <td>
                  <strong>${this.escapeHtml(conditions.hours)}</strong>
                  ${conditions.timeNotes ? `<div style="font-size:12px; color:var(--text-yellow); margin-top:2px;">※ ${this.escapeHtml(conditions.timeNotes)}</div>` : ''}
                </td>
              </tr>
            ` : ''}
            ${conditions.limit ? `
              <tr>
                <th>限定数</th>
                <td>${this.escapeHtml(conditions.limit)} ${conditions.soldOutEnd ? '<span style="font-size:12px; color:var(--text-yellow);">（売切終了）</span>' : ''}</td>
              </tr>
            ` : ''}
            ${store.takeout ? `
              <tr>
                <th>テイクアウト</th>
                <td>${this.escapeHtml(store.takeout)}</td>
              </tr>
            ` : ''}
          </table>

          ${isExcludedFromAllStores ? `
            <div style="margin-top: 10px; padding: 8px 10px; background: #000000; border: 1px dashed var(--border-gold); border-radius: 4px; font-size: 12px; color: var(--text-main); line-height: 1.5;">
              <span style="color:var(--text-yellow); font-weight:bold;">※ 全店制覇に関するご案内：</span>イベント期間中1日のみ営業のため、本店舗へのご来店がなくても「全店制覇」を達成可能です（来店時は通常通り1軒に加算されます）。
            </div>
          ` : ''}
        </div>

        <!-- 3. 酔いどれセット情報 -->
        ${store.yoidoreSet && store.yoidoreSet.title ? `
          <div class="dq-window">
            <div class="dq-title-plate">◆ 酔いどれセット情報</div>
            <table class="dq-info-table">
              <tr>
                <th>セット名</th>
                <td><strong style="color:var(--text-yellow); font-size:15px;">${this.escapeHtml(store.yoidoreSet.title)}</strong></td>
              </tr>
              ${store.yoidoreSet.content ? `
                <tr>
                  <th>内容</th>
                  <td>${this.escapeHtml(store.yoidoreSet.content)}</td>
                </tr>
              ` : ''}
              ${(() => {
                const setPriceObj = formatPriceDisplay(store.yoidoreSet.price, false);
                if (!setPriceObj) return '';
                return `
                  <tr>
                    <th>金額</th>
                    <td>
                      <strong style="color:var(--text-yellow); font-size:17px;">${this.escapeHtml(setPriceObj.text)}</strong>
                      ${!setPriceObj.hasTax ? `<span style="font-size:12px; color:var(--text-dim); margin-left:4px;">(税込)</span>` : ''}
                    </td>
                  </tr>
                `;
              })()}
              ${store.yoidoreSet.charge ? `
                <tr>
                  <th>チャージ</th>
                  <td>${this.escapeHtml(store.yoidoreSet.charge === '込' ? '込' : (store.yoidoreSet.charge === '不要' || store.yoidoreSet.charge === '0' || store.yoidoreSet.charge === '無し' ? 'なし' : store.yoidoreSet.charge))}</td>
                </tr>
              ` : ''}
              ${store.yoidoreSet.notes ? `
                <tr>
                  <th>備考</th>
                  <td style="font-size:12.5px; color:var(--text-dim);">${this.escapeHtml(store.yoidoreSet.notes)}</td>
                </tr>
              ` : ''}
            </table>
          </div>
        ` : ''}

        <!-- 4. お遊びゲーム情報 -->
        ${(store.isQuestActive && store.quest && store.quest.title && store.quest.title !== '？？？？？') ? `
          <div class="dq-window">
            <div class="dq-title-plate">◆ お遊びゲーム情報</div>
            <table class="dq-info-table">
              <tr>
                <th>ゲーム名</th>
                <td><strong style="color:var(--text-yellow); font-size:15px;">${this.escapeHtml(store.quest.title)}</strong></td>
              </tr>
              ${store.quest.content ? `
                <tr>
                  <th>内容</th>
                  <td>${this.escapeHtml(store.quest.content)}</td>
                </tr>
              ` : ''}
              <tr>
                <th>料金</th>
                <td>
                  ${(() => {
                    const questPriceObj = formatPriceDisplay(store.quest.price, true);
                    if (questPriceObj && !questPriceObj.isFree) {
                      return `<strong style="color:var(--text-yellow); font-size:16px;">${this.escapeHtml(questPriceObj.text)}</strong>${!questPriceObj.hasTax ? '<span style="font-size:12px; color:var(--text-dim); margin-left:4px;">(税込)</span>' : ''}`;
                    }
                    return `<strong style="color:var(--text-yellow);">参加無料</strong>`;
                  })()}
                  ${store.quest.charge && store.quest.charge !== '不要' && store.quest.charge !== '0' && store.quest.charge !== '無し' ? `<span style="font-size:12px; color:var(--text-dim); margin-left:6px;">(チャージ: ${this.escapeHtml(store.quest.charge)})</span>` : ''}
                </td>
              </tr>
              ${store.quest.notes ? `
                <tr>
                  <th>備考</th>
                  <td style="font-size:12.5px; color:var(--text-dim);">${this.escapeHtml(store.quest.notes)}</td>
                </tr>
              ` : ''}
            </table>
          </div>
        ` : ''}

        <!-- 5. オモロイ人（酒場写真） -->
        ${(store.photoUrl || store.photo_url) ? `
          <div class="dq-window">
            <div class="dq-title-plate">◆ オモロイ人</div>
            <div class="detail-photo-box">
              <img src="${this.escapeHtml(store.photoUrl || store.photo_url)}" alt="${this.escapeHtml(store.name)}のオモロイ人写真" class="detail-photo-img" onerror="this.closest('.dq-window').style.display='none';">
            </div>
          </div>
        ` : ''}

        <!-- 6. 外部リンク＆戻るコマンド -->
        <div class="dq-window gold-window">
          <div class="dq-title-plate">◆ アクション</div>
          <div class="dq-command-list">
            <a href="${this.escapeHtml(effectiveMapUrl)}" target="_blank" rel="noopener noreferrer" class="dq-cmd-btn cmd-accent">
              <span class="cmd-text">Googleマップで酒場へ行く</span>
              <span class="cmd-count">MAP</span>
            </a>
            ${validInstaUrl ? `
              <a href="${this.escapeHtml(validInstaUrl)}" target="_blank" rel="noopener noreferrer" class="dq-cmd-btn">
                <span class="cmd-text">酒場のInstagramを開く</span>
                <span class="cmd-count">SNS</span>
              </a>
            ` : ''}
            <button type="button" class="dq-cmd-btn cmd-back" id="btn-detail-back">
              <span class="cmd-text">酒場一覧へもどる</span>
            </button>
          </div>
        </div>

        ${this.getFooterVersionHTML()}
      </div>
    `;

    container.querySelectorAll('.dq-cmd-btn').forEach(btn => {
      btn.addEventListener('mouseenter', () => this.playCursorSE());
      if (btn.id === 'btn-detail-back') {
        btn.addEventListener('click', () => {
          this.goBack();
        });
      } else {
        btn.addEventListener('click', () => {
          this.playSelectSE();
        });
      }
    });
  }
}

window.YoidoreQuestApp = YoidoreQuestApp;

// DOM読み込み完了時にアプリ起動（タイミング問わず即座に確実に初期化）
function initYoidoreApp() {
  if (!window.app) {
    window.app = new YoidoreQuestApp();
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initYoidoreApp);
} else {
  initYoidoreApp();
}
