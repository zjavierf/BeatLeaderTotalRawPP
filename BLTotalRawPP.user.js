// ==UserScript==
// @name         BeatLeader Total Raw PP
// @namespace    https://beatleader.com/
// @version      1.0.0
// @description  Displays total raw PP styled to match BeatLeader's PP palette under weighted PP.
// @match        https://beatleader.com/u/*
// @grant        GM_xmlhttpRequest
// @connect      api.beatleader.xyz
// ==/UserScript==

(function () {
  'use strict';

  const BADGE_ID = 'tm-beatleader-total-raw-pp';
  const cache = new Map();
  let activePlayerId = null;

  function getPlayerIdFromUrl() {
    const match = window.location.pathname.match(/^\/u\/([^/?#]+)/);
    return match ? decodeURIComponent(match[1]) : null;
  }

  function gmGetJson(url) {
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method: 'GET',
        url,
        headers: { Accept: 'application/json' },
        onload: (res) => {
          if (res.status >= 200 && res.status < 300) {
            try {
              resolve(JSON.parse(res.responseText));
            } catch (err) {
              reject(err);
            }
          } else {
            reject(new Error(`HTTP ${res.status} for ${url}`));
          }
        },
        onerror: () => reject(new Error(`Network error for ${url}`))
      });
    });
  }

  async function fetchTotalRawPp(playerId) {
    if (cache.has(playerId)) {
      return cache.get(playerId);
    }

    const pageSize = 100;
    let page = 1;
    let totalRawPp = 0;

    while (true) {
      const url =
        `https://api.beatleader.xyz/player/${encodeURIComponent(playerId)}/scores` +
        `?sortBy=pp&order=desc&page=${page}&count=${pageSize}`;
      const data = await gmGetJson(url);
      const scores = Array.isArray(data?.data) ? data.data : [];

      if (scores.length === 0) {
        break;
      }

      for (const entry of scores) {
        const rawPp = typeof entry?.pp === 'number' ? entry.pp : 0;
        if (rawPp > 0) {
          totalRawPp += rawPp;
        }
      }

      const totalCount = data?.metadata?.total;
      if (typeof totalCount === 'number' && page * pageSize >= totalCount) {
        break;
      }
      if (scores.length < pageSize) {
        break;
      }

      page += 1;
    }

    const rounded = Number(totalRawPp.toFixed(2));
    cache.set(playerId, rounded);
    return rounded;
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

  function renderBadge(anchor, contentText, titleText) {
    let badge = document.getElementById(BADGE_ID);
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
      badge.style.background = 'rgba(148, 103, 189, 0.22)';
      badge.style.border = '1px solid rgba(186, 148, 224, 0.34)';
      badge.style.color = '#e9d8fd';
      badge.style.textAlign = 'center';
      badge.style.willChange = 'transform';
    }

    badge.textContent = contentText;
    badge.title = titleText;

    if (anchor.nextSibling !== badge) {
      anchor.insertAdjacentElement('afterend', badge);
    }

    requestAnimationFrame(() => alignBadgeToAnchor(badge, anchor));
  }

  async function syncProfileRawPp() {
    const playerId = getPlayerIdFromUrl();
    if (!playerId) return;

    if (playerId !== activePlayerId) {
      activePlayerId = playerId;
      const existing = document.getElementById(BADGE_ID);
      if (existing) existing.remove();
    }

    const anchor = findWeightedPpAnchor();
    if (!anchor) return;

    if (!document.getElementById(BADGE_ID)) {
      renderBadge(anchor, 'Raw PP: ...', 'Calculating total raw PP from BeatLeader API');
    }

    try {
      const totalRaw = await fetchTotalRawPp(playerId);
      const currentAnchor = findWeightedPpAnchor();
      if (currentAnchor && getPlayerIdFromUrl() === playerId) {
        renderBadge(
          currentAnchor,
          `Raw: ${totalRaw.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}pp`,
          'Sum of raw PP across ranked scores'
        );
      }
    } catch (err) {
      const currentAnchor = findWeightedPpAnchor();
      if (currentAnchor && getPlayerIdFromUrl() === playerId) {
        renderBadge(currentAnchor, 'Raw PP: err', String(err.message || err));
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
    if (!document.getElementById(BADGE_ID)) {
      syncProfileRawPp();
    }
  });

  observer.observe(document.body || document.documentElement, {
    childList: true,
    subtree: true
  });

  syncProfileRawPp();
})();
