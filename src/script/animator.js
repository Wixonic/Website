import logger from "/script/logger.js";

/**
 * @typedef {"pq" | "hlg" | "srgb"} TransferFunction
 * @typedef {"bt2020" | "rec2020" | "p3" | "bt709" | "srgb"} ColorGamut
 *
 * @typedef {Object} VideoSource
 * @property {string} src - Video file URL.
 * @property {string} type - MIME type with codecs string (e.g. 'video/mp4; codecs="hvc1"').
 * @property {boolean} [alpha] - True if the stream carries an alpha channel.
 * @property {boolean} [hdr] - True if the stream is HDR (PQ/HLG).
 * @property {TransferFunction} [transfer] - Transfer function for HDR MediaCapabilities probing.
 * @property {ColorGamut} [colorGamut] - Color gamut for MediaCapabilities probing.
 * @property {number} [width] - Video pixel width.
 * @property {number} [height] - Video pixel height.
 * @property {number} [fps] - Video frame rate.
 * @property {number} [bitrate] - Video bitrate in bits per second.
 *
 * @typedef {Object} AnimationStep
 * @property {string} id - Unique identifier for the step.
 * @property {VideoSource[]} sources - Candidate video encodings for this step.
 * @property {string} [frame] - Static image fallback (used for loader and prefers-reduced-motion).
 * @property {string} [frameAlt] - Accessible alt text for the static frame.
 * @property {boolean} [transparent] - True if this step requires transparency.
 * @property {boolean} [loop] - True if this step should loop when no next step is queued.
 * @property {number} [preloadLeadTime] - Seconds before end to start playing the next buffered video.
 *
 * @typedef {Object} Capabilities
 * @property {boolean} isWebKit - True on Safari / iOS WebKit browsers (where WebM VP9 alpha is unreliable/unsupported).
 * @property {boolean} supportsHdrDisplay - True if the display matches (dynamic-range: high).
 * @property {boolean} prefersReducedMotion - True if (prefers-reduced-motion: reduce) matches.
 * @property {boolean} hasMediaCapabilities - True if navigator.mediaCapabilities.decodingInfo is available.
 * @property {boolean} hasVideoFrameCallback - True if HTMLVideoElement.prototype.requestVideoFrameCallback is available.
 *
 * @typedef {Object} RankedSource
 * @property {VideoSource} source
 * @property {boolean} smooth
 * @property {boolean} powerEfficient
 * @property {number} score
 *
 * @typedef {Object} AnimatorOptions
 * @property {HTMLImageElement} [frameElement] - Existing loader/poster <img> element to reuse.
 * @property {HTMLElement} [accessibilityLabelElement] - Existing element to display "Accessibility mode" in reduced-motion mode.
 * @property {string} [accessibilityLabel="Accessibility mode"] - Text shown on the loader when prefers-reduced-motion is active.
 * @property {"cover" | "contain" | "fill" | "scale-down" | "none"} [objectFit="cover"] - CSS object-fit applied to video and frame elements.
 * @property {string} [objectPosition="center"] - CSS object-position applied to video and frame elements.
 * @property {"anonymous" | "use-credentials" | ""} [crossOrigin="anonymous"] - crossOrigin attribute for cross-domain assets.
 * @property {boolean} [allowHdr=true] - Allow selecting HDR variants when supported by display and decoder.
 * @property {boolean} [allowOpaqueFallback=false] - Allow falling back to opaque video if no alpha source is supported.
 * @property {boolean} [requireSmooth=false] - Exclude sources where MediaCapabilities reports smooth === false.
 * @property {number} [maxResolution=4096] - Upper resolution cap (pixels on longest edge) when choosing a variant.
 * @property {number} [preloadAhead=1] - Number of queued steps to preload ahead of the active step.
 * @property {number} [preloadLeadTime=0.08] - Default seconds before end to pre-trigger the next video.
 * @property {boolean} [useBlobPreload=true] - Download selected video into a Blob objectURL to eliminate network stalls.
 * @property {boolean} [pauseWhenHidden=true] - Pause playback when the tab becomes hidden.
 * @property {() => void} [onReady] - Called when the loader switches to the first frame (video or static accessibility frame).
 * @property {(step: AnimationStep, source: VideoSource | null) => void} [onStepStart]
 * @property {(step: AnimationStep) => void} [onStepEnd]
 * @property {() => void} [onComplete] - Called when the final non-looping step finishes playing.
 * @property {(mode: "motion" | "accessibility") => void} [onModeChange]
 * @property {(error: Error, step: AnimationStep | null, source?: VideoSource | null) => void} [onError]
 */

/** @type {Capabilities | null} */
let cachedCapabilities = null;

/** @type {HTMLVideoElement | null} */
let probeVideo = null;

/**
 * Returns a reusable detached <video> element for canPlayType checks.
 * @returns {HTMLVideoElement | null}
 */
const getProbeVideo = () => {
	if (typeof document === "undefined") return null;
	if (!probeVideo) probeVideo = document.createElement("video");
	return probeVideo;
};

/**
 * Detects Safari and all iOS/iPadOS browsers (which all use WebKit and do not support WebM VP9 alpha).
 * @returns {boolean}
 */
const detectWebKit = () => {
	if (typeof navigator === "undefined") return false;
	const ua = navigator.userAgent || "";
	const isIOS = /iP(hone|ad|od)/i.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
	if (isIOS) return true;
	const isSafari = /Safari/i.test(ua) && !/Chrome|Chromium|CriOS|Edg|EdgA|EdgiOS|OPR|Firefox|FxiOS|Android/i.test(ua);
	return isSafari;
};

/**
 * Normalizes color gamut names to the MediaCapabilities spec vocabulary.
 * @param {ColorGamut | undefined} gamut
 * @returns {"srgb" | "p3" | "rec2020" | undefined}
 */
const normalizeColorGamut = (gamut) => {
	if (!gamut) return undefined;
	if (gamut === "bt2020" || gamut === "rec2020") return "rec2020";
	if (gamut === "p3") return "p3";
	if (gamut === "bt709" || gamut === "srgb") return "srgb";
	return undefined;
};

/**
 * Detects browser and display capabilities relevant to video playback.
 * @param {boolean} [forceRefresh=false]
 * @returns {Capabilities}
 */
const detectCapabilities = (forceRefresh = false) => {
	if (cachedCapabilities && !forceRefresh) {
		return {
			...cachedCapabilities,
			supportsHdrDisplay: typeof window !== "undefined" && window.matchMedia ? window.matchMedia("(dynamic-range: high)").matches : false,
			prefersReducedMotion: typeof window !== "undefined" && window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)").matches : false
		};
	}

	const supportsHdrDisplay = typeof window !== "undefined" && window.matchMedia
		? window.matchMedia("(dynamic-range: high)").matches
		: false;
	const prefersReducedMotion = typeof window !== "undefined" && window.matchMedia
		? window.matchMedia("(prefers-reduced-motion: reduce)").matches
		: false;

	cachedCapabilities = {
		isWebKit: detectWebKit(),
		supportsHdrDisplay,
		prefersReducedMotion,
		hasMediaCapabilities: typeof navigator !== "undefined" && Boolean(navigator.mediaCapabilities && typeof navigator.mediaCapabilities.decodingInfo === "function"),
		hasVideoFrameCallback: typeof HTMLVideoElement !== "undefined" && "requestVideoFrameCallback" in HTMLVideoElement.prototype
	};

	return { ...cachedCapabilities };
};

/**
 * Checks whether a source is a WebM container with alpha.
 * @param {VideoSource} source
 * @returns {boolean}
 */
const isWebmAlpha = (source) => Boolean(source.alpha && /video\/webm/i.test(source.type));

/**
 * Checks whether a source is an HEVC (hvc1) MP4/MOV container with alpha.
 * @param {VideoSource} source
 * @returns {boolean}
 */
const isHevcAlpha = (source) => Boolean(source.alpha && /video\/(mp4|quicktime)/i.test(source.type) && /hvc1/i.test(source.type));

/**
 * Computes a codec preference score. Higher values are preferred.
 * @param {VideoSource} source
 * @param {Capabilities} capabilities
 * @returns {number}
 */
const getCodecScore = (source, capabilities) => {
	const type = source.type || "";
	if (source.alpha) {
		if (capabilities.isWebKit && isHevcAlpha(source)) return 40;
		if (!capabilities.isWebKit && isWebmAlpha(source)) return 40;
		return 10;
	}

	if (/av01/i.test(type)) return capabilities.isWebKit ? 32 : 40;
	if (/hvc1|hev1/i.test(type)) return capabilities.isWebKit ? 40 : 30;
	if (/vp0?9/i.test(type)) return capabilities.isWebKit ? 20 : 34;
	if (/avc1/i.test(type)) return 24;
	return 15;
};

/**
 * Probes decoding support and smoothness for a single source.
 * @param {VideoSource} source
 * @param {Capabilities} capabilities
 * @returns {Promise<{ supported: boolean, smooth: boolean, powerEfficient: boolean }>}
 */
const probeSource = async (source, capabilities) => {
	if (!source || !source.src || !source.type) return { supported: false, smooth: false, powerEfficient: false };

	// WebKit can claim VP9 support while ignoring or corrupting its alpha plane.
	if (capabilities.isWebKit && isWebmAlpha(source)) return { supported: false, smooth: false, powerEfficient: false };

	// Non-WebKit browsers do not decode HEVC alpha natively.
	if (!capabilities.isWebKit && isHevcAlpha(source)) return { supported: false, smooth: false, powerEfficient: false };

	// Avoid serving HDR streams to SDR displays where tone-mapping may look washed out.
	if (source.hdr && !capabilities.supportsHdrDisplay) return { supported: false, smooth: false, powerEfficient: false };

	const video = getProbeVideo();
	if (video) {
		const canPlay = video.canPlayType(source.type);
		if (!canPlay) return { supported: false, smooth: false, powerEfficient: false };
	}

	if (capabilities.hasMediaCapabilities && source.width && source.height) {
		try {
			/** @type {VideoConfiguration} */
			const videoConfig = {
				contentType: source.type,
				width: source.width,
				height: source.height,
				bitrate: source.bitrate || 4000000,
				framerate: source.fps || 30
			};

			if (source.hdr) {
				videoConfig.transferFunction = source.transfer === "hlg" ? "hlg" : "pq";
				const gamut = normalizeColorGamut(source.colorGamut || "bt2020");
				if (gamut) videoConfig.colorGamut = gamut;
			} else if (source.colorGamut) {
				const gamut = normalizeColorGamut(source.colorGamut);
				if (gamut) videoConfig.colorGamut = gamut;
			}

			const info = await navigator.mediaCapabilities.decodingInfo({
				type: "file",
				video: videoConfig
			});

			return {
				supported: Boolean(info.supported),
				smooth: Boolean(info.smooth),
				powerEfficient: Boolean(info.powerEfficient)
			};
		} catch (unsafeError) {
			// Fall back to canPlayType when MediaCapabilities rejects an unfamiliar codec/field.
		}
	}

	return {
		supported: true,
		smooth: true,
		powerEfficient: false
	};
};

/**
 * Computes a resolution fit score so we pick the smallest resolution that satisfies targetSize,
 * or the largest available resolution below targetSize.
 * @param {VideoSource} source
 * @param {number} targetSize
 * @param {number} maxResolution
 * @returns {number}
 */
const getResolutionScore = (source, targetSize, maxResolution) => {
	const longestEdge = Math.max(source.width || 0, source.height || 0);
	if (!longestEdge) return 0;
	if (longestEdge > maxResolution) return -1000;

	if (longestEdge >= targetSize) {
		// Prefer the smallest encoding that is at least targetSize (saves bandwidth & VRAM).
		return 100 - Math.min(90, (longestEdge - targetSize) / 64);
	}

	// Below target: prefer the largest available.
	return Math.min(95, (longestEdge / Math.max(1, targetSize)) * 95);
};

/**
 * Selects and ranks compatible video sources for an animation step.
 * @param {AnimationStep} step
 * @param {Object} [options]
 * @param {number} [options.targetSize=1024]
 * @param {number} [options.maxResolution=4096]
 * @param {boolean} [options.allowHdr=true]
 * @param {boolean} [options.allowOpaqueFallback=false]
 * @param {boolean} [options.requireSmooth=false]
 * @param {Capabilities} [options.capabilities]
 * @returns {Promise<RankedSource[]>}
 */
const selectSources = async (step, options = {}) => {
	const capabilities = options.capabilities || detectCapabilities();
	const targetSize = options.targetSize || 1024;
	const maxResolution = options.maxResolution || 4096;
	const allowHdr = options.allowHdr !== false;
	const allowOpaqueFallback = Boolean(options.allowOpaqueFallback);
	const requireSmooth = Boolean(options.requireSmooth);

	if (!step || !Array.isArray(step.sources) || step.sources.length === 0) return [];

	const results = await Promise.all(step.sources.map(async (source) => {
		if (source.hdr && !allowHdr) return null;
		if (step.transparent && !source.alpha && !allowOpaqueFallback) return null;

		const longestEdge = Math.max(source.width || 0, source.height || 0);
		if (longestEdge > maxResolution) return null;

		const probe = await probeSource(source, capabilities);
		if (!probe.supported) return null;
		if (requireSmooth && !probe.smooth) return null;

		let score = 0;

		// Transparency match.
		if (step.transparent) score += source.alpha ? 500 : -200;
		else if (source.alpha) score -= 100;

		// HDR preference when allowed and supported by display.
		if (source.hdr && allowHdr && capabilities.supportsHdrDisplay) score += 200;

		// Smoothness & efficiency from MediaCapabilities.
		if (probe.smooth) score += 150;
		if (probe.powerEfficient) score += 25;

		// Resolution fit and codec preference.
		score += getResolutionScore(source, targetSize, maxResolution);
		score += getCodecScore(source, capabilities);

		return /** @type {RankedSource} */ ({
			source,
			smooth: probe.smooth,
			powerEfficient: probe.powerEfficient,
			score
		});
	}));

	return results
		.filter((entry) => entry !== null)
		.sort((a, b) => b.score - a.score);
};

/**
 * Waits until the next frame rendered by a video element (or falls back to rAF).
 * @param {HTMLVideoElement} video
 * @param {Capabilities} capabilities
 * @returns {Promise<void>}
 */
const waitForRenderedFrame = (video, capabilities) => {
	return new Promise((resolve) => {
		let done = false;
		const finish = () => {
			if (done) return;
			done = true;
			resolve();
		};

		if (capabilities.hasVideoFrameCallback && typeof video.requestVideoFrameCallback === "function") {
			const timeout = setTimeout(finish, 120);
			video.requestVideoFrameCallback(() => {
				clearTimeout(timeout);
				finish();
			});
			return;
		}

		requestAnimationFrame(() => requestAnimationFrame(finish));
	});
};

/**
 * Waits until a video element has decoded enough data to render a frame.
 * @param {HTMLVideoElement} video
 * @param {AbortSignal} [signal]
 * @returns {Promise<void>}
 */
const waitForVideoReady = (video, signal) => {
	if (video.readyState >= 2) return Promise.resolve();

	return new Promise((resolve, reject) => {
		const cleanup = () => {
			video.removeEventListener("loadeddata", onReady);
			video.removeEventListener("canplay", onReady);
			video.removeEventListener("error", onError);
			if (signal) signal.removeEventListener("abort", onAbort);
		};

		const onReady = () => {
			cleanup();
			resolve();
		};

		const onError = () => {
			cleanup();
			const mediaError = video.error;
			reject(new Error(mediaError ? `Video decode error (code ${mediaError.code})` : "Video failed to load"));
		};

		const onAbort = () => {
			cleanup();
			reject(new DOMException("Video loading aborted", "AbortError"));
		};

		if (signal && signal.aborted) {
			onAbort();
			return;
		}

		video.addEventListener("loadeddata", onReady, { once: true });
		video.addEventListener("canplay", onReady, { once: true });
		video.addEventListener("error", onError, { once: true });
		if (signal) signal.addEventListener("abort", onAbort, { once: true });
	});
};

/**
 * Safely calls video.play() and converts rejections into a resolved boolean instead of throwing unhandled promises.
 * @param {HTMLVideoElement} video
 * @returns {Promise<{ ok: boolean, error?: Error }>}
 */
const safePlay = async (video) => {
	try {
		const result = video.play();
		if (result && typeof result.then === "function") await result;
		return { ok: true };
	} catch (unsafeError) {
		const error = unsafeError instanceof Error ? unsafeError : new Error(String(unsafeError));
		return { ok: false, error };
	}
};

/**
 * Seamless, muted, double-buffered video animator with HDR/alpha selection and reduced-motion accessibility mode.
 */
class Animator {
	/**
	 * @param {HTMLElement} container
	 * @param {AnimatorOptions} [options={}]
	 */
	constructor(container, options = {}) {
		if (!container || !(container instanceof HTMLElement)) {
			throw new TypeError("Animator requires a valid container HTMLElement");
		}

		/** @type {HTMLElement} */
		this.container = container;
		/** @type {AnimatorOptions} */
		this.options = {
			accessibilityLabel: "Accessibility mode",
			objectFit: "cover",
			objectPosition: "center",
			crossOrigin: "anonymous",
			allowHdr: true,
			allowOpaqueFallback: false,
			requireSmooth: false,
			maxResolution: 4096,
			preloadAhead: 1,
			preloadLeadTime: 0.08,
			useBlobPreload: true,
			pauseWhenHidden: true,
			...options
		};

		this._capabilities = detectCapabilities();
		this._destroyed = false;
		this._started = false;
		this._running = false;
		this._pausedByUser = false;

		/** @type {AnimationStep[]} */
		this._queue = [];
		/** @type {AnimationStep | null} */
		this._currentStep = null;
		/** @type {VideoSource | null} */
		this._currentSource = null;
		/** @type {string | null} */
		this._currentCacheKey = null;

		/** @type {AnimationStep | null} */
		this._preparedStep = null;
		/** @type {VideoSource | null} */
		this._preparedSource = null;
		/** @type {string | null} */
		this._preparedCacheKey = null;
		/** @type {Promise<boolean> | null} */
		this._preparePromise = null;
		/** @type {AbortController | null} */
		this._prepareAbort = null;
		this._transitioning = false;

		/** @type {Map<string, { url: string, isObjectUrl: boolean, refCount: number, abortController?: AbortController, promise?: Promise<string> }>} */
		this._cache = new Map();
		/** @type {Set<string>} */
		this._warmedKeys = new Set();
		/** @type {Map<string, Promise<void>>} */
		this._imageCache = new Map();

		/** @type {number | null} */
		this._rafId = null;
		/** @type {number | null} */
		this._vfcId = null;
		/** @type {HTMLVideoElement | null} */
		this._watchedVideo = null;

		this._createdFrame = false;
		this._createdAccessibilityLabel = false;
		this._restoreContainerPosition = false;

		this._onEnded = this._handleEnded.bind(this);
		this._onVisibilityChange = this._handleVisibilityChange.bind(this);
		this._onReducedMotionChange = this._handleReducedMotionChange.bind(this);
		this._onHdrDisplayChange = this._handleHdrDisplayChange.bind(this);

		this._setupDom();
		this._setupListeners();
	}

	/** @returns {boolean} */
	get isReducedMotion() {
		return this._capabilities.prefersReducedMotion;
	}

	/** @returns {boolean} */
	get isRunning() {
		return this._running;
	}

	/** @returns {boolean} */
	get hasNext() {
		return Boolean(this._preparedStep || this._queue.length > 0);
	}

	/** @returns {AnimationStep | null} */
	get currentStep() {
		return this._currentStep;
	}

	/** @returns {Capabilities} */
	get capabilities() {
		return { ...this._capabilities };
	}

	/**
	 * Initializes the stacked loader image and double-buffered video elements.
	 */
	_setupDom() {
		const computedStyle = window.getComputedStyle(this.container);
		if (computedStyle.position === "static") {
			this.container.style.position = "relative";
			this._restoreContainerPosition = true;
		}

		// Frame / loader image.
		if (this.options.frameElement) {
			this._frameElement = this.options.frameElement;
		} else {
			const existingImg = this.container.querySelector("img[data-animator-frame]");
			if (existingImg instanceof HTMLImageElement) {
				this._frameElement = existingImg;
			} else {
				this._frameElement = document.createElement("img");
				this._frameElement.dataset.animatorFrame = "true";
				this._frameElement.draggable = false;
				this._applyLayerStyle(this._frameElement, 3, 1);
				this.container.appendChild(this._frameElement);
				this._createdFrame = true;
			}
		}

		// Accessibility mode indicator (shown on the classic loader in prefers-reduced-motion mode).
		if (this.options.accessibilityLabelElement) {
			this._accessibilityElement = this.options.accessibilityLabelElement;
		} else {
			this._accessibilityElement = document.createElement("span");
			this._accessibilityElement.dataset.animatorAccessibility = "true";
			this._accessibilityElement.setAttribute("role", "status");
			this._accessibilityElement.setAttribute("aria-live", "polite");
			this._accessibilityElement.textContent = this.options.accessibilityLabel || "Accessibility mode";
			Object.assign(this._accessibilityElement.style, {
				position: "absolute",
				left: "50%",
				bottom: "1.5rem",
				transform: "translateX(-50%)",
				zIndex: "4",
				pointerEvents: "none",
				display: "none",
				fontSize: "0.875rem",
				padding: "0.25rem 0.75rem",
				borderRadius: "9999px",
				background: "rgba(0, 0, 0, 0.7)",
				color: "#fff"
			});
			this.container.appendChild(this._accessibilityElement);
			this._createdAccessibilityLabel = true;
		}

		// Two stacked video slots for gapless double-buffered playback.
		this._videos = [this._createVideoElement(0), this._createVideoElement(1)];
		this._activeSlot = 0;
		this._videos.forEach((video) => {
			video.addEventListener("ended", this._onEnded);
			this.container.appendChild(video);
		});

		this._syncAccessibilityLabel(this.isReducedMotion && !this._started);
	}

	/**
	 * Creates a muted, inline, remote-playback-disabled video element.
	 * @param {number} slot
	 * @returns {HTMLVideoElement}
	 */
	_createVideoElement(slot) {
		const video = document.createElement("video");
		video.dataset.animatorSlot = String(slot);
		video.muted = true;
		video.defaultMuted = true;
		video.playsInline = true;
		video.controls = false;
		video.preload = "auto";
		video.draggable = false;
		video.disableRemotePlayback = true;
		video.setAttribute("muted", "");
		video.setAttribute("playsinline", "");
		video.setAttribute("webkit-playsinline", "");
		video.setAttribute("disableremoteplayback", "");
		video.setAttribute("aria-hidden", "true");
		if (this.options.crossOrigin !== undefined && this.options.crossOrigin !== "") {
			video.crossOrigin = this.options.crossOrigin;
		}
		this._applyLayerStyle(video, slot === 0 ? 2 : 1, 0);
		return video;
	}

	/**
	 * Applies stacked absolute positioning styles to a media layer.
	 * @param {HTMLElement} element
	 * @param {number} zIndex
	 * @param {number} opacity
	 */
	_applyLayerStyle(element, zIndex, opacity) {
		Object.assign(element.style, {
			position: "absolute",
			inset: "0",
			width: "100%",
			height: "100%",
			objectFit: this.options.objectFit || "cover",
			objectPosition: this.options.objectPosition || "center",
			pointerEvents: "none",
			zIndex: String(zIndex),
			opacity: String(opacity)
		});
	}

	/**
	 * Registers visibility and media-query listeners.
	 */
	_setupListeners() {
		if (typeof document !== "undefined") {
			document.addEventListener("visibilitychange", this._onVisibilityChange);
		}

		if (typeof window !== "undefined" && window.matchMedia) {
			this._reducedMotionMq = window.matchMedia("(prefers-reduced-motion: reduce)");
			this._hdrMq = window.matchMedia("(dynamic-range: high)");
			if (this._reducedMotionMq.addEventListener) {
				this._reducedMotionMq.addEventListener("change", this._onReducedMotionChange);
			}
			if (this._hdrMq.addEventListener) {
				this._hdrMq.addEventListener("change", this._onHdrDisplayChange);
			}
		}
	}

	/**
	 * Shows or hides the "Accessibility mode" indicator on the loader.
	 * @param {boolean} visible
	 */
	_syncAccessibilityLabel(visible) {
		if (!this._accessibilityElement) return;
		this._accessibilityElement.textContent = this.options.accessibilityLabel || "Accessibility mode";
		if (this._createdAccessibilityLabel) {
			this._accessibilityElement.style.display = visible ? "inline-flex" : "none";
		} else {
			this._accessibilityElement.hidden = !visible;
		}
		this.container.dataset.animatorMode = this.isReducedMotion ? "accessibility" : "motion";
	}

	/**
	 * Computes target edge length in physical pixels based on container size and DPR.
	 * @returns {number}
	 */
	_getTargetSize() {
		const rect = this.container.getBoundingClientRect();
		const dpr = typeof window !== "undefined" ? (window.devicePixelRatio || 1) : 1;
		const maxRes = this.options.maxResolution || 4096;

		let cssEdge = Math.max(rect.width, rect.height);
		if (!cssEdge && typeof window !== "undefined") {
			cssEdge = Math.min(window.innerWidth, window.innerHeight);
		}
		if (!cssEdge) return Math.min(1024, maxRes);

		return Math.min(maxRes, Math.ceil(cssEdge * dpr));
	}

	/**
	 * Emits an error through logger.warn and the optional callback without triggering fatalError.
	 * @param {Error} error
	 * @param {AnimationStep | null} step
	 * @param {VideoSource | null} [source=null]
	 */
	_reportError(error, step, source = null) {
		logger.warn("[Animator]", error.message, source ? source.src : (step ? step.id : ""));
		if (typeof this.options.onError === "function") {
			try {
				this.options.onError(error, step, source);
			} catch (callbackError) {
				logger.warn("[Animator] onError callback failed", String(callbackError));
			}
		}
	}

	/**
	 * Preloads a static image frame so it is decoded before display.
	 * @param {string} src
	 * @returns {Promise<void>}
	 */
	_preloadImage(src) {
		if (!src) return Promise.resolve();
		const existing = this._imageCache.get(src);
		if (existing) return existing;

		const promise = new Promise((resolve) => {
			const img = new Image();
			if (this.options.crossOrigin !== undefined && this.options.crossOrigin !== "") {
				img.crossOrigin = this.options.crossOrigin;
			}
			img.onload = () => resolve();
			img.onerror = () => resolve();
			img.src = src;
		});

		this._imageCache.set(src, promise);
		return promise;
	}

	/**
	 * Fetches a video source into a Blob objectURL (with direct URL fallback on CORS/network failure).
	 * @param {string} src
	 * @param {AbortSignal} [externalSignal]
	 * @returns {Promise<string>}
	 */
	_acquireSourceUrl(src, externalSignal) {
		const existing = this._cache.get(src);
		if (existing) {
			existing.refCount += 1;
			if (existing.url) return Promise.resolve(existing.url);
			if (existing.promise) return existing.promise;
		}

		if (!this.options.useBlobPreload || typeof fetch !== "function" || typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
			this._cache.set(src, { url: src, isObjectUrl: false, refCount: 1 });
			return Promise.resolve(src);
		}

		const abortController = new AbortController();
		const onExternalAbort = () => abortController.abort();
		if (externalSignal) {
			if (externalSignal.aborted) abortController.abort();
			else externalSignal.addEventListener("abort", onExternalAbort, { once: true });
		}

		/** @type {{ url: string, isObjectUrl: boolean, refCount: number, abortController?: AbortController, promise?: Promise<string> }} */
		const entry = {
			url: "",
			isObjectUrl: false,
			refCount: 1,
			abortController
		};

		const promise = (async () => {
			try {
				const fetchOptions = {
					signal: abortController.signal,
					mode: this.options.crossOrigin === "" ? "no-cors" : "cors",
					credentials: this.options.crossOrigin === "use-credentials" ? "include" : "omit"
				};
				const response = await fetch(src, fetchOptions);
				if (!response.ok) throw new Error(`HTTP ${response.status} while fetching video`);
				const blob = await response.blob();
				if (this._destroyed || abortController.signal.aborted) {
					throw new DOMException("Preload aborted", "AbortError");
				}
				const objectUrl = URL.createObjectURL(blob);
				entry.url = objectUrl;
				entry.isObjectUrl = true;
				entry.abortController = undefined;
				entry.promise = undefined;
				return objectUrl;
			} catch (unsafeError) {
				const error = unsafeError instanceof Error ? unsafeError : new Error(String(unsafeError));
				if (error.name === "AbortError" || this._destroyed) {
					throw error;
				}
				// Fall back to direct URL streaming if fetch/CORS fails.
				logger.warn("[Animator] Blob preload failed, falling back to direct URL", error.message, src);
				entry.url = src;
				entry.isObjectUrl = false;
				entry.abortController = undefined;
				entry.promise = undefined;
				return src;
			} finally {
				if (externalSignal) externalSignal.removeEventListener("abort", onExternalAbort);
			}
		})();

		entry.promise = promise;
		this._cache.set(src, entry);
		return promise;
	}

	/**
	 * Decrements the reference count for a cached URL and revokes its objectURL when unused.
	 * @param {string | null} src
	 */
	_releaseSourceUrl(src) {
		if (!src) return;
		const entry = this._cache.get(src);
		if (!entry) return;

		entry.refCount -= 1;
		if (entry.refCount <= 0) {
			if (entry.abortController) entry.abortController.abort();
			if (entry.isObjectUrl && entry.url && typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
				URL.revokeObjectURL(entry.url);
			}
			this._cache.delete(src);
		}
	}

	/**
	 * Clears a video element back to an idle state.
	 * @param {HTMLVideoElement} video
	 */
	_resetVideoElement(video) {
		video.pause();
		video.loop = false;
		video.removeAttribute("src");
		try {
			video.load();
		} catch (unsafeError) {
			// Ignore reset errors in detached/restricted contexts.
		}
		video.style.opacity = "0";
		video.style.zIndex = "1";
	}

	/**
	 * Shows the static frame image and hides both video elements.
	 * @param {string} [src]
	 * @param {string} [alt]
	 */
	setFrame(src, alt) {
		if (src && this._frameElement.src !== src) {
			this._frameElement.src = src;
		}
		if (typeof alt === "string") {
			this._frameElement.alt = alt;
		}
		this._frameElement.style.opacity = "1";
		this._frameElement.style.zIndex = "3";
		this._frameElement.hidden = false;
	}

	/**
	 * Hides the static frame image once a video frame is ready to paint.
	 */
	_hideFrame() {
		this._frameElement.style.opacity = "0";
		this._frameElement.style.zIndex = "0";
	}

	/**
	 * Selects and loads the best playable source for a step into the given video element.
	 * Automatically retries lower-ranked compatible sources if a candidate fails.
	 * @param {HTMLVideoElement} video
	 * @param {AnimationStep} step
	 * @param {AbortSignal} [signal]
	 * @returns {Promise<{ source: VideoSource, cacheKey: string } | null>}
	 */
	async _loadStepIntoVideo(video, step, signal) {
		const ranked = await selectSources(step, {
			targetSize: this._getTargetSize(),
			maxResolution: this.options.maxResolution,
			allowHdr: this.options.allowHdr,
			allowOpaqueFallback: this.options.allowOpaqueFallback,
			requireSmooth: this.options.requireSmooth,
			capabilities: this._capabilities
		});

		if (ranked.length === 0) return null;

		for (const candidate of ranked) {
			if (this._destroyed || (signal && signal.aborted)) return null;

			const srcKey = candidate.source.src;
			let acquired = false;
			try {
				const resolvedUrl = await this._acquireSourceUrl(srcKey, signal);
				acquired = true;
				if (this._warmedKeys.has(srcKey)) {
					this._warmedKeys.delete(srcKey);
					this._releaseSourceUrl(srcKey);
				}
				if (this._destroyed || (signal && signal.aborted)) {
					this._releaseSourceUrl(srcKey);
					return null;
				}

				video.pause();
				video.loop = Boolean(step.loop && this._queue.length === 0);
				video.src = resolvedUrl;
				video.load();
				await waitForVideoReady(video, signal);

				if (video.currentTime !== 0) {
					try {
						video.currentTime = 0;
					} catch (unsafeError) {
						// Some browsers reject seeking before metadata settles; safe to ignore at t=0.
					}
				}

				return { source: candidate.source, cacheKey: srcKey };
			} catch (unsafeError) {
				const error = unsafeError instanceof Error ? unsafeError : new Error(String(unsafeError));
				if (acquired) this._releaseSourceUrl(srcKey);
				if (error.name === "AbortError" || this._destroyed) return null;
				this._reportError(error, step, candidate.source);
			}
		}

		return null;
	}

	/**
	 * Preloads one or more steps. In prefers-reduced-motion mode, only static frames are preloaded.
	 * @param {AnimationStep | AnimationStep[]} steps
	 * @returns {Promise<void>}
	 */
	async preload(steps) {
		if (this._destroyed) return;
		const list = Array.isArray(steps) ? steps : [steps];
		if (list.length === 0) return;

		await Promise.all(list.map(async (step) => {
			if (!step) return;
			if (step.frame) await this._preloadImage(step.frame);
			if (this.isReducedMotion) return;

			const ranked = await selectSources(step, {
				targetSize: this._getTargetSize(),
				maxResolution: this.options.maxResolution,
				allowHdr: this.options.allowHdr,
				allowOpaqueFallback: this.options.allowOpaqueFallback,
				requireSmooth: this.options.requireSmooth,
				capabilities: this._capabilities
			});

			if (ranked.length === 0) return;
			const srcKey = ranked[0].source.src;
			// Only warm the cache if not already cached or warmed.
			if (!this._cache.has(srcKey) && !this._warmedKeys.has(srcKey)) {
				this._warmedKeys.add(srcKey);
				try {
					await this._acquireSourceUrl(srcKey);
				} catch (unsafeError) {
					this._warmedKeys.delete(srcKey);
					this._releaseSourceUrl(srcKey);
					const error = unsafeError instanceof Error ? unsafeError : new Error(String(unsafeError));
					if (error.name !== "AbortError") this._reportError(error, step, ranked[0].source);
				}
			}
		}));
	}

	/**
	 * Replaces the pending queue of steps.
	 * @param {AnimationStep[]} steps
	 */
	setQueue(steps) {
		this._queue = Array.isArray(steps) ? steps.slice() : [];
		if (this._running && !this.isReducedMotion) {
			this._updateActiveLoopFlag();
			this._prepareNextIfNeeded();
		}
	}

	/**
	 * Appends one or more steps to the queue.
	 * @param {AnimationStep | AnimationStep[]} stepOrSteps
	 */
	enqueue(stepOrSteps) {
		const list = Array.isArray(stepOrSteps) ? stepOrSteps : [stepOrSteps];
		this._queue.push(...list.filter(Boolean));
		if (this._running && !this.isReducedMotion) {
			this._updateActiveLoopFlag();
			this._prepareNextIfNeeded();
		}
	}

	/**
	 * Places a step at the front of the queue (optionally transitioning to it immediately).
	 * @param {AnimationStep} step
	 * @param {boolean} [immediate=false]
	 * @returns {Promise<void>}
	 */
	async playNext(step, immediate = false) {
		if (this._destroyed || !step) return;
		this._cancelPrepared();
		this._queue.unshift(step);

		if (this.isReducedMotion) {
			const next = this._queue.shift() || null;
			if (next) {
				this._currentStep = next;
				if (next.frame) {
					await this._preloadImage(next.frame);
					this.setFrame(next.frame, next.frameAlt);
				}
				if (typeof this.options.onStepStart === "function") this.options.onStepStart(next, null);
			}
			return;
		}

		if (!this._running) return;
		this._updateActiveLoopFlag();
		await this._prepareNextIfNeeded();
		if (immediate) await this._transitionToPrepared();
	}

	/**
	 * Starts playback after the page/site has finished loading.
	 * In prefers-reduced-motion mode, shows "Accessibility mode" on the loader, skips all videos,
	 * and displays the static frame.
	 * @param {AnimationStep} [initialStep]
	 * @returns {Promise<void>}
	 */
	async start(initialStep) {
		if (this._destroyed) return;
		if (initialStep) this._queue.unshift(initialStep);

		const step = this._queue.shift() || null;
		this._started = true;
		this._pausedByUser = false;

		if (this.isReducedMotion) {
			this._running = false;
			this._syncAccessibilityLabel(true);
			if (typeof this.options.onModeChange === "function") this.options.onModeChange("accessibility");

			if (step && step.frame) {
				await this._preloadImage(step.frame);
				this.setFrame(step.frame, step.frameAlt);
			}

			this._currentStep = step;
			this._currentSource = null;
			this._syncAccessibilityLabel(false);
			if (typeof this.options.onReady === "function") this.options.onReady();
			if (step && typeof this.options.onStepStart === "function") this.options.onStepStart(step, null);
			return;
		}

		this._syncAccessibilityLabel(false);
		if (typeof this.options.onModeChange === "function") this.options.onModeChange("motion");

		if (!step) {
			if (typeof this.options.onReady === "function") this.options.onReady();
			return;
		}

		this._running = true;
		const activeVideo = this._videos[this._activeSlot];
		const loaded = await this._loadStepIntoVideo(activeVideo, step);

		if (this._destroyed) return;

		if (!loaded) {
			this._running = false;
			this._currentStep = step;
			this._currentSource = null;
			if (step.frame) this.setFrame(step.frame, step.frameAlt);
			if (typeof this.options.onReady === "function") this.options.onReady();
			if (typeof this.options.onStepStart === "function") this.options.onStepStart(step, null);
			return;
		}

		const playResult = await safePlay(activeVideo);
		if (!playResult.ok) {
			this._reportError(playResult.error || new Error("Autoplay blocked"), step, loaded.source);
			this._releaseSourceUrl(loaded.cacheKey);
			this._resetVideoElement(activeVideo);
			this._running = false;
			this._currentStep = step;
			this._currentSource = null;
			if (step.frame) this.setFrame(step.frame, step.frameAlt);
			if (typeof this.options.onReady === "function") this.options.onReady();
			if (typeof this.options.onStepStart === "function") this.options.onStepStart(step, null);
			return;
		}

		// Wait until the browser has actually painted the first decoded frame before cutting the loader.
		await waitForRenderedFrame(activeVideo, this._capabilities);
		if (this._destroyed) return;

		activeVideo.style.zIndex = "2";
		activeVideo.style.opacity = "1";
		this._hideFrame();

		this._currentStep = step;
		this._currentSource = loaded.source;
		this._currentCacheKey = loaded.cacheKey;

		if (typeof this.options.onReady === "function") this.options.onReady();
		if (typeof this.options.onStepStart === "function") this.options.onStepStart(step, loaded.source);

		this._updateActiveLoopFlag();
		this._startEndWatcher(activeVideo);
		this._prepareNextIfNeeded();
	}

	/**
	 * Pauses active playback.
	 */
	pause() {
		this._pausedByUser = true;
		this._stopEndWatcher();
		const activeVideo = this._videos[this._activeSlot];
		if (activeVideo) activeVideo.pause();
	}

	/**
	 * Resumes active playback (ignored in reduced-motion mode).
	 * @returns {Promise<void>}
	 */
	async resume() {
		if (this._destroyed || this.isReducedMotion || !this._running) return;
		this._pausedByUser = false;
		const activeVideo = this._videos[this._activeSlot];
		if (!activeVideo || !this._currentStep) return;

		const playResult = await safePlay(activeVideo);
		if (!playResult.ok) {
			this._reportError(playResult.error || new Error("Failed to resume playback"), this._currentStep, this._currentSource);
			return;
		}
		this._startEndWatcher(activeVideo);
	}

	/**
	 * Updates native looping on the active video depending on whether another step is queued.
	 */
	_updateActiveLoopFlag() {
		const activeVideo = this._videos[this._activeSlot];
		if (!activeVideo || !this._currentStep) return;
		activeVideo.loop = Boolean(this._currentStep.loop && this._queue.length === 0 && !this._preparedStep);
	}

	/**
	 * Preloads the next step into the standby video slot (and warms upcoming queue entries).
	 * @returns {Promise<boolean>}
	 */
	_prepareNextIfNeeded() {
		if (this._destroyed || this.isReducedMotion || !this._running) return Promise.resolve(false);
		if (this._preparedStep && this._preparePromise) return this._preparePromise;
		if (this._queue.length === 0) return Promise.resolve(false);

		const nextStep = this._queue[0];
		const standbySlot = 1 - this._activeSlot;
		const standbyVideo = this._videos[standbySlot];

		this._preparedStep = nextStep;
		this._prepareAbort = new AbortController();
		const signal = this._prepareAbort.signal;

		this._preparePromise = (async () => {
			const loaded = await this._loadStepIntoVideo(standbyVideo, nextStep, signal);
			if (this._destroyed || signal.aborted) return false;

			if (!loaded) {
				this._preparedStep = null;
				this._preparedSource = null;
				this._preparedCacheKey = null;
				this._preparePromise = null;
				return false;
			}

			this._preparedSource = loaded.source;
			this._preparedCacheKey = loaded.cacheKey;
			this._updateActiveLoopFlag();

			// Warm any additional steps within preloadAhead.
			const aheadCount = Math.max(1, this.options.preloadAhead || 1);
			if (aheadCount > 1 && this._queue.length > 1) {
				const extraSteps = this._queue.slice(1, aheadCount);
				this.preload(extraSteps);
			}

			return true;
		})();

		return this._preparePromise;
	}

	/**
	 * Aborts and releases any currently prepared standby step.
	 */
	_cancelPrepared() {
		if (this._prepareAbort) {
			this._prepareAbort.abort();
			this._prepareAbort = null;
		}
		if (this._preparedCacheKey) {
			this._releaseSourceUrl(this._preparedCacheKey);
			this._preparedCacheKey = null;
		}
		const standbyVideo = this._videos[1 - this._activeSlot];
		if (standbyVideo) this._resetVideoElement(standbyVideo);
		this._preparedStep = null;
		this._preparedSource = null;
		this._preparePromise = null;
	}

	/**
	 * Monitors the active video so the standby slot starts playing slightly before the current clip ends.
	 * @param {HTMLVideoElement} video
	 */
	_startEndWatcher(video) {
		this._stopEndWatcher();
		this._watchedVideo = video;

		const check = () => {
			if (this._destroyed || !this._running || this._pausedByUser || this._watchedVideo !== video) return;

			const step = this._currentStep;
			const duration = video.duration;
			const hasNext = Boolean(this._preparedStep || this._queue.length > 0);

			if (hasNext && Number.isFinite(duration) && duration > 0 && !this._transitioning) {
				const configuredLead = step && typeof step.preloadLeadTime === "number"
					? step.preloadLeadTime
					: (this.options.preloadLeadTime ?? 0.08);
				const leadTime = Math.min(Math.max(0.02, configuredLead), duration * 0.25);

				if (duration - video.currentTime <= leadTime) {
					this._transitionToPrepared();
					return;
				}
			}

			this._scheduleWatcherTick(video, check);
		};

		this._scheduleWatcherTick(video, check);
	}

	/**
	 * Schedules the next playback watcher check using requestVideoFrameCallback when available.
	 * @param {HTMLVideoElement} video
	 * @param {() => void} callback
	 */
	_scheduleWatcherTick(video, callback) {
		if (this._capabilities.hasVideoFrameCallback && typeof video.requestVideoFrameCallback === "function") {
			this._vfcId = video.requestVideoFrameCallback(callback);
		} else {
			this._rafId = requestAnimationFrame(callback);
		}
	}

	/**
	 * Cancels any pending watcher tick.
	 */
	_stopEndWatcher() {
		if (this._vfcId !== null && this._watchedVideo && typeof this._watchedVideo.cancelVideoFrameCallback === "function") {
			this._watchedVideo.cancelVideoFrameCallback(this._vfcId);
		}
		this._vfcId = null;

		if (this._rafId !== null) {
			cancelAnimationFrame(this._rafId);
			this._rafId = null;
		}
		this._watchedVideo = null;
	}

	/**
	 * Seamlessly swaps from the active video slot to the prepared standby video slot.
	 * @returns {Promise<void>}
	 */
	async _transitionToPrepared() {
		if (this._transitioning || this._destroyed || this.isReducedMotion) return;
		this._transitioning = true;
		this._stopEndWatcher();

		const prevSlot = this._activeSlot;
		const nextSlot = 1 - prevSlot;
		const prevVideo = this._videos[prevSlot];
		const nextVideo = this._videos[nextSlot];
		const prevStep = this._currentStep;
		const prevCacheKey = this._currentCacheKey;

		try {
			if (!this._preparedStep && this._queue.length > 0) {
				await this._prepareNextIfNeeded();
			} else if (this._preparePromise) {
				await this._preparePromise;
			}

			if (this._destroyed || this.isReducedMotion) return;

			if (!this._preparedStep || !this._preparedSource) {
				// No playable next video: if there's a queued step with a static frame, fall back to it.
				const fallbackStep = this._queue.shift() || null;
				if (prevStep && typeof this.options.onStepEnd === "function") this.options.onStepEnd(prevStep);

				if (fallbackStep && fallbackStep.frame) {
					await this._preloadImage(fallbackStep.frame);
					this.setFrame(fallbackStep.frame, fallbackStep.frameAlt);
					this._resetVideoElement(prevVideo);
					this._releaseSourceUrl(prevCacheKey);
					this._currentStep = fallbackStep;
					this._currentSource = null;
					this._currentCacheKey = null;
					this._running = false;
					if (typeof this.options.onStepStart === "function") this.options.onStepStart(fallbackStep, null);
				} else if (prevStep && prevStep.loop) {
					prevVideo.loop = true;
					await safePlay(prevVideo);
					this._startEndWatcher(prevVideo);
				} else {
					this._running = false;
					if (typeof this.options.onComplete === "function") this.options.onComplete();
				}
				return;
			}

			const nextStep = this._preparedStep;
			const nextSource = this._preparedSource;
			const nextCacheKey = this._preparedCacheKey;

			// Remove the prepared step from the head of the queue.
			if (this._queue[0] === nextStep) this._queue.shift();

			const playResult = await safePlay(nextVideo);
			if (!playResult.ok) {
				this._reportError(playResult.error || new Error("Failed to start next animation"), nextStep, nextSource);
				this._cancelPrepared();
				if (prevStep && typeof this.options.onStepEnd === "function") this.options.onStepEnd(prevStep);
				if (nextStep.frame) this.setFrame(nextStep.frame, nextStep.frameAlt);
				this._resetVideoElement(prevVideo);
				this._releaseSourceUrl(prevCacheKey);
				this._currentStep = nextStep;
				this._currentSource = null;
				this._currentCacheKey = null;
				this._running = false;
				return;
			}

			// Wait for the next video's first rendered frame before swapping layers.
			await waitForRenderedFrame(nextVideo, this._capabilities);
			if (this._destroyed) return;

			// Place the new video on top, make it visible immediately, then hide and reset the old slot.
			nextVideo.style.zIndex = "2";
			nextVideo.style.opacity = "1";
			this._hideFrame();
			prevVideo.style.zIndex = "1";
			prevVideo.style.opacity = "0";

			this._activeSlot = nextSlot;
			this._currentStep = nextStep;
			this._currentSource = nextSource;
			this._currentCacheKey = nextCacheKey;

			this._preparedStep = null;
			this._preparedSource = null;
			this._preparedCacheKey = null;
			this._preparePromise = null;
			this._prepareAbort = null;

			this._resetVideoElement(prevVideo);
			this._releaseSourceUrl(prevCacheKey);

			if (prevStep && typeof this.options.onStepEnd === "function") this.options.onStepEnd(prevStep);
			if (typeof this.options.onStepStart === "function") this.options.onStepStart(nextStep, nextSource);

			this._updateActiveLoopFlag();
			this._startEndWatcher(nextVideo);
			this._prepareNextIfNeeded();
		} finally {
			this._transitioning = false;
		}
	}

	/**
	 * Fallback transition trigger when a video emits the native "ended" event.
	 * @param {Event} event
	 */
	_handleEnded(event) {
		if (this._destroyed || this.isReducedMotion) return;
		if (event.target !== this._videos[this._activeSlot]) return;
		if (this._transitioning) return;

		if (this._preparedStep || this._queue.length > 0) {
			this._transitionToPrepared();
			return;
		}

		const endedStep = this._currentStep;
		if (endedStep && endedStep.loop) return;

		this._running = false;
		if (endedStep && typeof this.options.onStepEnd === "function") {
			this.options.onStepEnd(endedStep);
		}
		if (typeof this.options.onComplete === "function") {
			this.options.onComplete();
		}
	}

	/**
	 * Pauses playback when the tab is hidden and resumes when visible again.
	 */
	_handleVisibilityChange() {
		if (this._destroyed || !this.options.pauseWhenHidden || this.isReducedMotion || !this._running) return;
		const activeVideo = this._videos[this._activeSlot];
		if (!activeVideo) return;

		if (document.hidden) {
			this._stopEndWatcher();
			activeVideo.pause();
		} else if (!this._pausedByUser) {
			safePlay(activeVideo).then((result) => {
				if (result.ok && !this._destroyed && !document.hidden) {
					this._startEndWatcher(activeVideo);
				}
			});
		}
	}

	/**
	 * Reacts immediately if the user toggles prefers-reduced-motion while the page is open.
	 * @param {MediaQueryListEvent} event
	 */
	_handleReducedMotionChange(event) {
		if (this._destroyed) return;
		this._capabilities.prefersReducedMotion = event.matches;

		if (event.matches) {
			this._stopEndWatcher();
			this._cancelPrepared();
			this._videos.forEach((video) => this._resetVideoElement(video));
			this._releaseSourceUrl(this._currentCacheKey);
			this._currentCacheKey = null;
			this._currentSource = null;
			this._running = false;
			if (this._currentStep && this._currentStep.frame) {
				this.setFrame(this._currentStep.frame, this._currentStep.frameAlt);
			}
			this._syncAccessibilityLabel(!this._started);
			if (typeof this.options.onModeChange === "function") this.options.onModeChange("accessibility");
		} else {
			this._syncAccessibilityLabel(false);
			if (typeof this.options.onModeChange === "function") this.options.onModeChange("motion");
		}
	}

	/**
	 * Keeps HDR display capability in sync if a window moves between SDR and HDR displays.
	 * @param {MediaQueryListEvent} event
	 */
	_handleHdrDisplayChange(event) {
		if (this._destroyed) return;
		this._capabilities.supportsHdrDisplay = event.matches;
	}

	/**
	 * Stops playback, aborts pending downloads, revokes Blob URLs, and removes listeners.
	 */
	destroy() {
		if (this._destroyed) return;
		this._destroyed = true;
		this._running = false;

		this._stopEndWatcher();
		this._cancelPrepared();

		if (typeof document !== "undefined") {
			document.removeEventListener("visibilitychange", this._onVisibilityChange);
		}

		if (this._reducedMotionMq && this._reducedMotionMq.removeEventListener) {
			this._reducedMotionMq.removeEventListener("change", this._onReducedMotionChange);
		}
		if (this._hdrMq && this._hdrMq.removeEventListener) {
			this._hdrMq.removeEventListener("change", this._onHdrDisplayChange);
		}

		this._videos.forEach((video) => {
			video.removeEventListener("ended", this._onEnded);
			this._resetVideoElement(video);
			video.remove();
		});

		if (this._createdFrame && this._frameElement) {
			this._frameElement.remove();
		}
		if (this._createdAccessibilityLabel && this._accessibilityElement) {
			this._accessibilityElement.remove();
		}
		if (this._restoreContainerPosition) {
			this.container.style.position = "";
		}

		for (const entry of this._cache.values()) {
			if (entry.abortController) entry.abortController.abort();
			if (entry.isObjectUrl && entry.url && typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
				URL.revokeObjectURL(entry.url);
			}
		}
		this._cache.clear();
		this._warmedKeys.clear();
		this._imageCache.clear();
		this._queue = [];
		this._currentStep = null;
		this._currentSource = null;
		this._currentCacheKey = null;
	}
};

/**
 * Convenience factory to instantiate an Animator.
 * @param {HTMLElement} container
 * @param {AnimatorOptions} [options={}]
 * @returns {Animator}
 */
const createAnimator = (container, options = {}) => new Animator(container, options);

export { Animator, createAnimator, detectCapabilities, selectSources, normalizeColorGamut };
export default { Animator, createAnimator, detectCapabilities, selectSources, normalizeColorGamut };