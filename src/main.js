import logger from "/script/logger.js";
import { init as initIcons } from "/script/icons.js";
import { createAnimator } from "/script/animator.js";

const waitForWindowLoad = () => {
	if (document.readyState === "complete") return Promise.resolve();
	return new Promise((resolve) => addEventListener("load", () => resolve(), { once: true }));
};

const hideLoader = (loaderElement) => {
	if (loaderElement) {
		loaderElement.classList.add("hidden");
		loaderElement.setAttribute("aria-hidden", "true");
	}
	document.body.classList.remove("is-loading");
};

const initLoader = async (readyPromise) => {
	const loaderElement = document.getElementById("loader");
	const stageElement = document.getElementById("loader-stage");
	if (!loaderElement || !stageElement) {
		document.body.classList.remove("is-loading");
		await readyPromise;
		return null;
	}

	const loaderConfig = (window.loaderConfig && typeof window.loaderConfig === "object")
		? window.loaderConfig
		: {};
	const pageAnimations = Array.isArray(window.pageAnimations)
		? window.pageAnimations.filter(Boolean)
		: [];

	const steps = [];

	// Fixed loading animation (shared across every page).
	if (Array.isArray(loaderConfig.sources) && loaderConfig.sources.length > 0) {
		steps.push({
			id: loaderConfig.id || "loader",
			frame: loaderConfig.frame || undefined,
			frameAlt: loaderConfig.frameAlt || undefined,
			transparent: Boolean(loaderConfig.transparent),
			loop: Boolean(loaderConfig.loop),
			preloadLeadTime: loaderConfig.preloadLeadTime,
			sources: loaderConfig.sources
		});
	}

	// Page-specific animations chained seamlessly after the loading animation.
	for (const step of pageAnimations) {
		steps.push({
			...step,
			frame: step.frame || loaderConfig.frame || undefined,
			frameAlt: step.frameAlt ?? loaderConfig.frameAlt ?? undefined
		});
	}

	if (steps.length === 0) {
		await readyPromise;
		hideLoader(loaderElement);
		window.animator = null;
		return null;
	}

	const dismissOnComplete = loaderConfig.dismissOnComplete !== false;
	const frameElement = document.getElementById("loader-frame");
	const accessibilityElement = document.getElementById("loader-accessibility");

	const animator = createAnimator(stageElement, {
		...(loaderConfig.options && typeof loaderConfig.options === "object" ? loaderConfig.options : {}),
		frameElement: frameElement instanceof HTMLImageElement ? frameElement : undefined,
		accessibilityLabelElement: accessibilityElement instanceof HTMLElement ? accessibilityElement : undefined,
		accessibilityLabel: loaderConfig.accessibilityLabel || "Accessibility mode",
		onStepStart: (step, source) => {
			// No video played (reduced-motion mode or static frame fallback): dismiss loader right away.
			if (!source && dismissOnComplete) {
				hideLoader(loaderElement);
			}
		},
		onComplete: () => {
			if (dismissOnComplete) {
				hideLoader(loaderElement);
			}
		}
	});

	window.animator = animator;
	animator.setQueue(steps);

	await Promise.all([
		readyPromise,
		animator.preload(steps[0])
	]);

	await animator.start();
	return animator;
};

const windowLoadPromise = waitForWindowLoad();

addEventListener("DOMContentLoaded", async () => {
	const iconsPromise = initIcons();
	const readyPromise = Promise.all([iconsPromise, windowLoadPromise]);
	await initLoader(readyPromise);
});

addEventListener("error", (event) => {
	event.preventDefault();
	const error = event.error instanceof Error ? event.error : new Error(event.error || event.message);
	logger.fatalError("Uncaught Exception", error.message, error.stack);
});

addEventListener("unhandledrejection", (event) => {
	event.preventDefault();
	const error = event.reason instanceof Error ? event.reason : new Error(event.reason);
	logger.fatalError("Unhandled Promise Rejection", error.message, error.stack);
});