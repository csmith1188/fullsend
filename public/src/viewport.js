import { screenAspect } from './screen-mode.js';

const RECOVERY_DELAYS_MS = [0, 80, 220, 500, 900];
const VIEWPORT_DRIFT_PX = 3;

// Standalone iOS reports can lag or disagree with the display: WebKit bugs 218983,
// 301172, 262207, and 313800.
function isPositiveFinite(value) {
  return Number.isFinite(value) && value > 0;
}

function roundPixel(value) {
  return Math.round(value * 10) / 10;
}

function getRect(element) {
  if (!element) return null;
  const rect = element.getBoundingClientRect();
  return {
    left: roundPixel(rect.left),
    top: roundPixel(rect.top),
    width: roundPixel(rect.width),
    height: roundPixel(rect.height),
    right: roundPixel(rect.right),
    bottom: roundPixel(rect.bottom),
  };
}

function isTextEntry(element) {
  if (!element) return false;
  const tagName = String(element.tagName || '').toLowerCase();
  return element.isContentEditable ||
    tagName === 'input' ||
    tagName === 'textarea' ||
    tagName === 'select';
}

export class ViewportManager {
  constructor({ app, viewport, gameCanvas, hudCanvas, getUICanvas, getMenuUI, getRenderer }) {
    this.app = app;
    this.viewport = viewport;
    this.gameCanvas = gameCanvas;
    this.hudCanvas = hudCanvas;
    this.getUICanvas = getUICanvas;
    this.getMenuUI = getMenuUI;
    this.getRenderer = getRenderer;
    this.sequence = 0;
    this.retryTimers = [];
    this.resetScrollPending = false;
    this.lastWarningSignature = '';
    this.lastWarningAt = 0;
    this.focusViewportHeight = null;

    window.addEventListener('resize', () => this.scheduleRecovery('window resize'));
    window.addEventListener('orientationchange', () => this.scheduleRecovery('orientationchange', true));
    window.addEventListener('pageshow', () => this.scheduleRecovery('pageshow', true));
    window.addEventListener('focus', () => this.scheduleRecovery('focus', true));
    window.addEventListener('scroll', () => this.scheduleRecovery('document scroll', true), { passive: true });
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) this.scheduleRecovery('visibilitychange', true);
    });
    document.addEventListener('focusin', (event) => {
      this.textEntryActive = isTextEntry(event.target);
      if (this.textEntryActive) {
        this.focusViewportHeight = window.visualViewport
          ? window.visualViewport.height
          : window.innerHeight;
      }
    });
    document.addEventListener('focusout', () => {
      setTimeout(() => {
        this.textEntryActive = isTextEntry(document.activeElement);
        if (!this.textEntryActive) {
          this.focusViewportHeight = null;
          this.scheduleRecovery('keyboard dismissal', true);
        }
      }, 120);
    });

    const visualViewport = window.visualViewport;
    if (visualViewport) {
      visualViewport.addEventListener('resize', () => {
        const keyboardDismissed = this.textEntryActive &&
          isPositiveFinite(this.focusViewportHeight) &&
          visualViewport.height >= this.focusViewportHeight - 80;
        this.scheduleRecovery(keyboardDismissed ? 'keyboard dismissal' : 'visualViewport resize', keyboardDismissed);
      });
      visualViewport.addEventListener('scroll', () => this.scheduleRecovery('visualViewport scroll'));
    }

    this._recover('initial layout', 0);
    this.scheduleRecovery('initial layout');
  }

  scheduleRecovery(reason, resetScroll = false) {
    this.sequence += 1;
    const sequence = this.sequence;
    this.resetScrollPending = this.resetScrollPending || resetScroll;
    for (const timer of this.retryTimers) clearTimeout(timer);
    this.retryTimers = RECOVERY_DELAYS_MS.map((delay, attempt) => setTimeout(() => {
      if (sequence !== this.sequence) return;
      this._recover(reason, attempt);
      if (attempt === RECOVERY_DELAYS_MS.length - 1) this.resetScrollPending = false;
    }, delay));
  }

  resetDisplay() {
    this.scheduleRecovery('manual display reset', true);
  }

  _setStyle(element, property, value) {
    if (element && element.style[property] !== value) element.style[property] = value;
  }

  _isStandalone() {
    return Boolean(
      (typeof navigator !== 'undefined' && navigator.standalone) ||
      (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches)
    );
  }

  _isIOS() {
    if (typeof navigator === 'undefined') return false;
    return /iPad|iPhone|iPod/.test(navigator.userAgent || '') ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  }

  _getSafeInsets() {
    const styles = getComputedStyle(document.documentElement);
    const read = (name) => {
      const value = Number.parseFloat(styles.getPropertyValue(name));
      return Number.isFinite(value) && value > 0 ? value : 0;
    };
    return {
      top: read('--fs-safe-top'),
      right: read('--fs-safe-right'),
      bottom: read('--fs-safe-bottom'),
      left: read('--fs-safe-left'),
    };
  }

  _getDisplaySize(standalone, visualViewport) {
    const innerWidth = window.innerWidth;
    const innerHeight = window.innerHeight;
    const iosStandalone = standalone && this._isIOS();
    const screenWidth = window.screen && window.screen.width;
    const screenHeight = window.screen && window.screen.height;
    const orientationQuery = window.matchMedia && window.matchMedia('(orientation: landscape)');
    const landscape = orientationQuery
      ? orientationQuery.matches
      : innerWidth > innerHeight;

    if (iosStandalone && isPositiveFinite(screenWidth) && isPositiveFinite(screenHeight)) {
      const screenIsLandscape = screenWidth > screenHeight;
      return screenIsLandscape === landscape
        ? { width: screenWidth, height: screenHeight, source: 'screen' }
        : { width: screenHeight, height: screenWidth, source: 'screen (orientation corrected)' };
    }

    const visualWidth = visualViewport && visualViewport.width;
    const visualHeight = visualViewport && visualViewport.height;
    if (isPositiveFinite(visualWidth) && isPositiveFinite(visualHeight)) {
      const heightRatio = innerHeight > 0 ? visualHeight / innerHeight : 1;
      if (!iosStandalone && innerHeight > 0 && (heightRatio < 0.65 || heightRatio > 1.35)) {
        return {
          width: isPositiveFinite(innerWidth) ? innerWidth : visualWidth,
          height: isPositiveFinite(innerHeight) ? innerHeight : visualHeight,
          source: 'window fallback (visual viewport disagrees)',
        };
      }
      return { width: visualWidth, height: visualHeight, source: 'visualViewport' };
    }

    const documentWidth = document.documentElement.clientWidth;
    const documentHeight = document.documentElement.clientHeight;
    return {
      width: isPositiveFinite(innerWidth) ? innerWidth : documentWidth,
      height: isPositiveFinite(innerHeight) ? innerHeight : documentHeight,
      source: 'window fallback',
    };
  }

  _recover(reason, attempt) {
    const activeElement = document.activeElement;
    this.textEntryActive = isTextEntry(activeElement);
    const scrollBeforeReset = { x: window.scrollX, y: window.scrollY };
    const unexpectedScroll = Math.abs(scrollBeforeReset.x) > 1 || Math.abs(scrollBeforeReset.y) > 1;
    const visualViewport = window.visualViewport;
    const keyboardOpen = this.textEntryActive &&
      isPositiveFinite(this.focusViewportHeight) &&
      visualViewport &&
      visualViewport.height < this.focusViewportHeight - 80;
    if (keyboardOpen) return;

    if (!this.textEntryActive &&
        (this.resetScrollPending || Math.abs(window.scrollX) > 1 || Math.abs(window.scrollY) > 1)) {
      if (Math.abs(window.scrollX) > 1 || Math.abs(window.scrollY) > 1) {
        window.scrollTo(0, 0);
        document.documentElement.scrollLeft = 0;
        document.documentElement.scrollTop = 0;
        if (document.body) {
          document.body.scrollLeft = 0;
          document.body.scrollTop = 0;
        }
      }
    }

    const standalone = this._isStandalone();
    const iosStandalone = standalone && this._isIOS();
    const display = this._getDisplaySize(standalone, visualViewport);
    const safe = this._getSafeInsets();
    const width = Math.max(1, display.width);
    const height = Math.max(1, display.height);
    const left = iosStandalone ? 0 : (visualViewport ? visualViewport.offsetLeft || 0 : 0);
    const top = iosStandalone ? 0 : (visualViewport ? visualViewport.offsetTop || 0 : 0);
    const safeLeft = Math.min(safe.left, width * 0.2);
    const safeRight = Math.min(safe.right, width * 0.2);
    const safeTop = Math.min(safe.top, height * 0.2);
    const safeBottom = Math.min(safe.bottom, height * 0.2);
    const availableWidth = Math.max(1, width - safeLeft - safeRight);
    const availableHeight = Math.max(1, height - safeTop - safeBottom);
    const aspect = screenAspect();
    const gameWidth = Math.min(availableWidth, availableHeight * aspect);
    const gameHeight = gameWidth / aspect;
    const gameLeft = safeLeft + (availableWidth - gameWidth) * 0.5;
    const gameTop = safeTop + (availableHeight - gameHeight) * 0.5;

    const rootWidth = `${left + width}px`;
    const rootHeight = `${top + height}px`;
    this._setStyle(document.documentElement, 'width', rootWidth);
    this._setStyle(document.documentElement, 'height', rootHeight);
    this._setStyle(document.body, 'width', rootWidth);
    this._setStyle(document.body, 'height', rootHeight);
    this._setStyle(this.app, 'left', `${left}px`);
    this._setStyle(this.app, 'top', `${top}px`);
    this._setStyle(this.app, 'width', `${width}px`);
    this._setStyle(this.app, 'height', `${height}px`);
    this._setStyle(this.viewport, 'left', `${gameLeft}px`);
    this._setStyle(this.viewport, 'top', `${gameTop}px`);
    this._setStyle(this.viewport, 'width', `${gameWidth}px`);
    this._setStyle(this.viewport, 'height', `${gameHeight}px`);

    const menuUI = this.getMenuUI();
    if (menuUI) menuUI.resize();
    const renderer = this.getRenderer();
    if (renderer && typeof renderer.resize === 'function') renderer.resize();

    const snapshot = this._snapshot({
      reason,
      attempt,
      standalone,
      iosStandalone,
      source: display.source,
      scrollBeforeReset,
      expected: { left: left + gameLeft, top: top + gameTop, width: gameWidth, height: gameHeight },
      safe,
    });
    const anomalies = this._findAnomalies(snapshot, visualViewport, standalone, display);
    if (unexpectedScroll) anomalies.unshift('document scrolled unexpectedly');
    if (anomalies.length) this._logAnomaly(snapshot, anomalies, attempt);
  }

  _snapshot(layout) {
    const uiCanvas = this.getUICanvas();
    const visualViewport = window.visualViewport;
    return {
      ...layout,
      window: { width: window.innerWidth, height: window.innerHeight },
      visualViewport: visualViewport ? {
        width: roundPixel(visualViewport.width),
        height: roundPixel(visualViewport.height),
        offsetLeft: roundPixel(visualViewport.offsetLeft || 0),
        offsetTop: roundPixel(visualViewport.offsetTop || 0),
        pageLeft: roundPixel(visualViewport.pageLeft || 0),
        pageTop: roundPixel(visualViewport.pageTop || 0),
        scale: roundPixel(visualViewport.scale || 1),
      } : null,
      scroll: { x: window.scrollX, y: window.scrollY },
      document: {
        width: document.documentElement.clientWidth,
        height: document.documentElement.clientHeight,
      },
      bounds: {
        app: getRect(this.app),
        viewport: getRect(this.viewport),
        gameCanvas: getRect(this.gameCanvas),
        hudCanvas: getRect(this.hudCanvas),
        uiCanvas: getRect(uiCanvas),
      },
      backing: {
        game: { width: this.gameCanvas.width, height: this.gameCanvas.height },
        hud: { width: this.hudCanvas.width, height: this.hudCanvas.height },
        ui: uiCanvas ? { width: uiCanvas.width, height: uiCanvas.height } : null,
        dpr: window.devicePixelRatio || 1,
      },
    };
  }

  _findAnomalies(snapshot, visualViewport, standalone, display) {
    const anomalies = [];
    if (Math.abs(snapshot.scroll.x) > 1 || Math.abs(snapshot.scroll.y) > 1) {
      anomalies.push('document is scrolled');
    }
    if (display.source.includes('disagrees')) {
      anomalies.push('visualViewport dimensions appear stale');
    }
    if (!standalone && visualViewport && visualViewport.scale <= 1.01 &&
        (Math.abs(visualViewport.offsetTop) > 2 || Math.abs(visualViewport.offsetLeft) > 2)) {
      anomalies.push('visualViewport offset is unexpected at page scale 1');
    }
    if (snapshot.iosStandalone && visualViewport) {
      const widthDrift = Math.abs(visualViewport.width - display.width);
      const heightDrift = Math.abs(visualViewport.height - display.height);
      if (widthDrift > Math.max(24, display.width * 0.08) ||
          heightDrift > Math.max(24, display.height * 0.06)) {
        anomalies.push('standalone visualViewport disagrees with screen geometry');
      }
      if (Math.abs(visualViewport.offsetTop) > 2 || Math.abs(visualViewport.offsetLeft) > 2) {
        anomalies.push('standalone visualViewport has an unexpected offset');
      }
    }
    const bounds = snapshot.bounds.viewport;
    const expected = snapshot.expected;
    if (bounds && (
      Math.abs(bounds.left - expected.left) > VIEWPORT_DRIFT_PX ||
      Math.abs(bounds.top - expected.top) > VIEWPORT_DRIFT_PX ||
      Math.abs(bounds.width - expected.width) > VIEWPORT_DRIFT_PX ||
      Math.abs(bounds.height - expected.height) > VIEWPORT_DRIFT_PX
    )) {
      anomalies.push('game viewport bounds do not match calculated display geometry');
    }
    const canvasBounds = [
      snapshot.bounds.gameCanvas,
      snapshot.bounds.hudCanvas,
      snapshot.bounds.uiCanvas,
    ];
    const referenceCanvas = canvasBounds[0];
    if (referenceCanvas && canvasBounds.slice(1).some((canvas) => canvas && (
      Math.abs(canvas.left - referenceCanvas.left) > VIEWPORT_DRIFT_PX ||
      Math.abs(canvas.top - referenceCanvas.top) > VIEWPORT_DRIFT_PX ||
      Math.abs(canvas.width - referenceCanvas.width) > VIEWPORT_DRIFT_PX ||
      Math.abs(canvas.height - referenceCanvas.height) > VIEWPORT_DRIFT_PX
    ))) {
      anomalies.push('canvas bounds are misaligned');
    }
    return anomalies;
  }

  _logAnomaly(snapshot, anomalies, attempt) {
    const signature = `${anomalies.join('|')}:${snapshot.window.width}x${snapshot.window.height}:` +
      `${snapshot.visualViewport ? `${snapshot.visualViewport.width}x${snapshot.visualViewport.height}` : 'no-vv'}`;
    const now = Date.now();
    if (signature === this.lastWarningSignature && now - this.lastWarningAt < 1200 && attempt !== RECOVERY_DELAYS_MS.length - 1) {
      return;
    }
    this.lastWarningSignature = signature;
    this.lastWarningAt = now;
    console.warn('[Viewport] Abnormal display layout detected:', { anomalies, ...snapshot });
  }
}
