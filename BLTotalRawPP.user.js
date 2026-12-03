// ==UserScript==
// @name         BeatLeader Total Raw PP
// @namespace    https://github.com/zjavierf/BeatLeaderTotalRawPP
// @version      1.1.0
// @description  Displays total raw PP styled to match BeatLeader's PP palette under weighted PP.
// @author       zjavierf
// @license      MIT
// @homepageURL  https://github.com/zjavierf/BeatLeaderTotalRawPP
// @supportURL   https://github.com/zjavierf/BeatLeaderTotalRawPP/issues
// @updateURL    https://raw.githubusercontent.com/zjavierf/BeatLeaderTotalRawPP/main/beatleader-total-raw-pp.user.js
// @downloadURL  https://raw.githubusercontent.com/zjavierf/BeatLeaderTotalRawPP/main/beatleader-total-raw-pp.user.js
// @match        https://beatleader.com/u/*
// @grant        GM_xmlhttpRequest
// @connect      api.beatleader.xyz
// ==/UserScript==

(function () {
  'use strict';

  const BADGE_ID = 'tm-beatleader-total-raw-pp';
  const PAGE_SIZE = 100;
  const INTER_PAGE_DELAY_MS = 300;
  const MAX_RETRIES = 4;

  const cache = new Map();
  const inFlight = new Map();
  let activePlayerId = null;
  let navigationGeneration = 0;
  let isSyncing = false;
  let pendingSync = false;

  function getPlayerIdFromUrl() {
    const match = window.location.pathname.match(/^\/u\/([^/?#]+)/);
    return match ? decodeURIComponent(match[1]) : null;
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function parseRetryAfterMs(headersText) {
    if (!headersText) return null;
    const match = headersText.match(/^retry-after:\s*(.+)$/im);
    if (!match) return null;

    const raw = match[1].trim();
    const seconds = Number(raw);
    if (Number.isFinite(seconds) && seconds >= 0) {
      return Math.ceil(seconds * 1000);
    }

    const dateMs = Date.parse(raw);
    if (!Number.isNaN(dateMs)) {
      return Math.max(0, dateMs - Date.now());
    }

    return null;
  }

  function gmRequestOnce(url) {
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method: 'GET',
        url,
        headers: { Accept: 'application/json' },
        onload: (res) => {
          resolve({
            status: res.status,
            responseText: res.responseText,
            responseHeaders: res.responseHeaders || ''
          });
        },
        onerror: () => reject(new Error(`Network error for ${url}`))
      });
    });
  }

  async function gmGetJsonWithRateLimit(url, generation) {
    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
      if (generation !== navigationGeneration) {
        throw new Error('Navigation cancelled');
      }

      const res = await gmRequestOnce(url);

      if (res.status >= 200 && res.status < 300) {
        try {
          return JSON.parse(res.responseText);
        } catch {
          throw new Error('Invalid JSON response');
        }
      }

      if (res.status === 429 && attempt < MAX_RETRIES) {
        const retryAfterMs = parseRetryAfterMs(res.responseHeaders);
        const backoffMs =
          retryAfterMs !== null
            ? retryAfterMs
            : Math.min(15000, 1000 * Math.pow(2, attempt) + Math.floor(Math.random() * 400));

        await sleep(backoffMs);
        continue;
      }

      throw new Error(`HTTP ${res.status}`);
    }

    throw new Error('Retry limit reached');
  }

  async function fetchTotalRawPp(playerId, generation) {
    if (cache.has(playerId)) {
      return cache.get(playerId);
    }

    if (inFlight.has(playerId)) {
      return inFlight.get(playerId);
    }

    const task = (async () => {
      let page = 1;
      let totalRawPp = 0;
      let rankedScoreCount = 0;

      while (true) {
        if (generation !== navigationGeneration) {
          throw new Error('Navigation cancelled');
        }

        const url =
          `https://api.beatleader.xyz/player/${encodeURIComponent(playerId)}/scores` +
          `?sortBy=pp&order=desc&page=${page}&count=${PAGE_SIZE}`;
        const data = await gmGetJsonWithRateLimit(url, generation);
        const scores = Array.isArray(data?.data) ? data.data : [];

        if (scores.length === 0) {
          break;
        }

        for (const entry of scores) {
          const rawPp = typeof entry?.pp === 'number' ? entry.pp : 0;
          if (rawPp > 0) {
            totalRawPp += rawPp;
            rankedScoreCount += 1;
          }
        }

        const totalCount = data?.metadata?.total;
        if (typeof totalCount === 'number' && page * PAGE_SIZE >= totalCount) {
          break;
        }
        if (scores.length < PAGE_SIZE) {
          break;
        }

        page += 1;
        await sleep(INTER_PAGE_DELAY_MS);
      }

      const result = {
        totalRawPp: Number(totalRawPp.toFixed(2)),
        rankedScoreCount
      };
      cache.set(playerId, result);
      return result;
    })();

    inFlight.set(playerId, task);
    try {
      return await task;
    } finally {
      inFlight.delete(playerId);
    }
  }

  function findWeightedPpAnchor() {
    const candidates = Array.from(document.querySelectorAll('div, span, button'));
    for (const el of candidates) {
      if (el.id === BADGE_ID || el.closest(`#${BADGE_ID}`)) continue;
      if (el.children.length > 2) continue;

      const text = (el.textContent || '').trim();
      if (/^[\d,]+\.\d{2}\s*pp$/i.test(text)) {
        const rect = el.getBoundingClientRect();
        if (rect.width > 40 && rect.height > 18) {
          return el;
        }
      }
    }
    return null;
  }

  function removeDuplicateBadges(keepBadge = null) {
    const all = Array.from(document.querySelectorAll(`#${BADGE_ID}`));
    if (all.length <= (keepBadge ? 1 : 0)) return;

    for (const el of all) {
      if (el !== keepBadge) {
        el.remove();
      }
    }
  }

  function alignBadgeToAnchor(badge, anchor) {
    const parent = badge.parentElement;
    if (!parent || !anchor) return;

    badge.style.transform = 'none';
    const anchorRect = anchor.getBoundingClientRect();
    const parentRect = parent.getBoundingClientRect();
    const badgeRect = badge.getBoundingClientRect();

    const anchorCenterX = anchorRect.left + anchorRect.width / 2;
    const currentBadgeCenterX = badgeRect.left + badgeRect.width / 2;
    const deltaX = anchorCenterX - currentBadgeCenterX;

    if (parentRect.width > 0 && Number.isFinite(deltaX)) {
      badge.style.transform = `translateX(${Math.round(deltaX)}px)`;
    }
  }

  function renderBadge(anchor, contentText, titleText, options = {}) {
    const existingList = Array.from(document.querySelectorAll(`#${BADGE_ID}`));
    let badge = existingList[0] || null;

    if (!badge) {
      badge = document.createElement('div');
      badge.id = BADGE_ID;
      badge.style.display = 'inline-flex';
      badge.style.alignItems = 'center';
      badge.style.justifyContent = 'center';
      badge.style.width = 'fit-content';
      badge.style.margin = '4px 0 0 0';
      badge.style.padding = '3px 9px';
      badge.style.borderRadius = '6px';
      badge.style.fontSize = '0.8em';
      badge.style.fontWeight = '600';
      badge.style.letterSpacing = '0.01em';
      badge.style.textAlign = 'center';
      badge.style.willChange = 'transform';
    }

    if (existingList.length > 1) {
      removeDuplicateBadges(badge);
    }

    badge.textContent = contentText;
    badge.title = titleText;
    badge.style.background = options.isError
      ? 'rgba(239, 68, 68, 0.16)'
      : 'rgba(148, 103, 189, 0.22)';
    badge.style.border = options.isError
      ? '1px solid rgba(248, 113, 113, 0.35)'
      : '1px solid rgba(186, 148, 224, 0.34)';
    badge.style.color = options.isError ? '#fca5a5' : '#e9d8fd';
    badge.style.cursor = options.onRetry ? 'pointer' : 'default';
    badge.onclick = options.onRetry || null;

    if (anchor.nextSibling !== badge) {
      anchor.insertAdjacentElement('afterend', badge);
    }

    requestAnimationFrame(() => {
      const currentAnchor = findWeightedPpAnchor();
      if (currentAnchor && badge.isConnected) {
        alignBadgeToAnchor(badge, currentAnchor);
      }
    });
  }

  async function syncProfileRawPp() {
    if (isSyncing) {
      pendingSync = true;
      return;
    }

    isSyncing = true;
    try {
      const playerId = getPlayerIdFromUrl();
      if (!playerId) {
        removeDuplicateBadges(null);
        return;
      }

      if (playerId !== activePlayerId) {
        activePlayerId = playerId;
        navigationGeneration += 1;
        removeDuplicateBadges(null);
      }

      const generation = navigationGeneration;
      const anchor = findWeightedPpAnchor();
      if (!anchor) return;

      if (!document.getElementById(BADGE_ID)) {
        renderBadge(anchor, 'Raw PP: ...', 'Calculating total raw PP from BeatLeader API');
      }

      try {
        const { totalRawPp, rankedScoreCount } = await fetchTotalRawPp(playerId, generation);
        const currentAnchor = findWeightedPpAnchor();
        if (!currentAnchor || getPlayerIdFromUrl() !== playerId || generation !== navigationGeneration) {
          return;
        }

        if (rankedScoreCount === 0) {
          renderBadge(
            currentAnchor,
            'Raw: 0.00pp',
            'No ranked scores with PP found on this profile'
          );
          return;
        }

        renderBadge(
          currentAnchor,
          `Raw: ${totalRawPp.toLocaleString(undefined, {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2
          })}pp`,
          `Sum of raw PP across ${rankedScoreCount} ranked score${rankedScoreCount === 1 ? '' : 's'}`
        );
      } catch (err) {
        if (String(err?.message || '') === 'Navigation cancelled') return;
        const currentAnchor = findWeightedPpAnchor();
        if (!currentAnchor || getPlayerIdFromUrl() !== playerId || generation !== navigationGeneration) {
          return;
        }

        renderBadge(
          currentAnchor,
          'Raw PP: N/A',
          'Could not load raw PP right now. Click to retry.',
          {
            isError: true,
            onRetry: () => {
              cache.delete(playerId);
              renderBadge(currentAnchor, 'Raw PP: ...', 'Retrying BeatLeader API request');
              syncProfileRawPp();
            }
          }
        );
      }
    } finally {
      isSyncing = false;
      if (pendingSync) {
        pendingSync = false;
        setTimeout(syncProfileRawPp, 50);
      }
    }
  }

  function hookHistoryNavigation() {
    const origPushState = history.pushState;
    const origReplaceState = history.replaceState;

    history.pushState = function (...args) {
      const result = origPushState.apply(this, args);
      window.dispatchEvent(new Event('locationchange'));
      return result;
    };

    history.replaceState = function (...args) {
      const result = origReplaceState.apply(this, args);
      window.dispatchEvent(new Event('locationchange'));
      return result;
    };

    window.addEventListener('popstate', () => {
      window.dispatchEvent(new Event('locationchange'));
    });

    window.addEventListener('locationchange', () => {
      setTimeout(syncProfileRawPp, 150);
    });
  }

  hookHistoryNavigation();

  window.addEventListener('resize', () => {
    const badge = document.getElementById(BADGE_ID);
    const anchor = findWeightedPpAnchor();
    if (badge && anchor) {
      alignBadgeToAnchor(badge, anchor);
    }
  });

  const observer = new MutationObserver(() => {
    const badgeCount = document.querySelectorAll(`#${BADGE_ID}`).length;
    if (badgeCount !== 1 && getPlayerIdFromUrl()) {
      syncProfileRawPp();
    }
  });

  observer.observe(document.body || document.documentElement, {
    childList: true,
    subtree: true
  });

  syncProfileRawPp();
})();
