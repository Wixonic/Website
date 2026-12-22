import { join } from "/script/path.js";

const maxLogs = 100;
const desktopMediaQuery = "(min-width: 45.01rem)";

const logsContainer = document.querySelector(".logs");
const logsList = document.querySelector(".logs-list");
const watchingElement = document.querySelector(".logs-watching");

let source = null;

const formatTime = (timestamp) => {
	const date = new Date(typeof timestamp === "number" ? timestamp : Date.now());
	return date.toLocaleTimeString("fr", {
		hour12: false,
		hour: "2-digit",
		minute: "2-digit",
		second: "2-digit",
		fractionalSecondDigits: 3
	});
};

const formatDateTime = (timestamp) => {
	const date = new Date(typeof timestamp === "number" ? timestamp : Date.now());
	const day = date.toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit", year: "numeric" });
	return `${day} ${formatTime(timestamp)}`;
};

const isNearBottom = () => {
	if (!logsList) return false;
	return logsList.scrollHeight - logsList.scrollTop - logsList.clientHeight < 48;
};

const setWatching = (count) => {
	if (!watchingElement) return;
	const value = Number.isFinite(count) && count >= 0 ? count : 0;
	watchingElement.textContent = `${value} watching`;
};

const removeEmptyState = () => {
	const emptyElement = logsList?.querySelector(".logs-empty");
	if (emptyElement) emptyElement.remove();
};

const showEmptyState = () => {
	if (!logsList || logsList.childElementCount > 0) return;

	const emptyElement = document.createElement("p");
	emptyElement.className = "logs-empty";
	emptyElement.textContent = "Waiting for events...";
	logsList.appendChild(emptyElement);
};

const appendLog = (entry) => {
	if (!logsList || !entry || typeof entry.message !== "string") return;

	removeEmptyState();
	const shouldScroll = isNearBottom();
	const level = ["info", "warn", "error", "debug"].includes(entry.level) ? entry.level : "info";

	const entryElement = document.createElement("div");
	entryElement.className = `log-entry log-entry--${level}`;

	const timeElement = document.createElement("span");
	timeElement.className = "log-time";
	timeElement.textContent = `${formatTime(entry.ts)} `;
	timeElement.title = formatDateTime(entry.ts);
	entryElement.appendChild(timeElement);

	if (typeof entry.source === "string" && entry.source.length > 0) {
		const sourceElement = document.createElement("span");
		sourceElement.className = "log-source";
		sourceElement.textContent = `[${entry.source}] `;
		entryElement.appendChild(sourceElement);
	}

	const messageElement = document.createElement("span");
	messageElement.className = "log-message";
	messageElement.textContent = entry.message;
	entryElement.appendChild(messageElement);

	logsList.appendChild(entryElement);

	const entries = logsList.querySelectorAll(".log-entry");
	if (entries.length > maxLogs) {
		for (let index = 0; index < entries.length - maxLogs; index++) entries[index].remove();
	}

	if (shouldScroll) logsList.scrollTop = logsList.scrollHeight;
};

const parseJson = (data) => {
	try {
		return JSON.parse(data);
	} catch (error) {
		return null;
	}
};

const disconnectStream = () => {
	if (!source) return;
	source.close();
	source = null;
	logsContainer?.classList.remove("is-connected");
};

const connectStream = () => {
	if (source || !logsContainer || !logsList) return;

	source = new EventSource(join(path.server.default, "logs/stream"));

	source.addEventListener("open", () => {
		logsContainer.classList.add("is-connected");
	});

	source.addEventListener("error", () => {
		logsContainer.classList.remove("is-connected");
	});

	source.addEventListener("watching", (event) => {
		const payload = parseJson(event.data);
		if (payload && typeof payload.count === "number") setWatching(payload.count);
		else if (event.data) setWatching(parseInt(event.data, 10));
	});

	source.addEventListener("history", (event) => {
		const entries = parseJson(event.data);
		if (!Array.isArray(entries)) return;

		logsList.replaceChildren();
		if (entries.length === 0) {
			showEmptyState();
			return;
		}

		entries.slice(-maxLogs).forEach((entry) => appendLog(entry));
		logsList.scrollTop = logsList.scrollHeight;
	});

	source.addEventListener("log", (event) => {
		const entry = parseJson(event.data);
		if (entry) appendLog(entry);
	});

	source.addEventListener("message", (event) => {
		const entry = parseJson(event.data);
		if (entry) appendLog(entry);
	});
};

fetch(join(path.server.default, "logs/view"), {
	method: "POST",
	keepalive: true
}).catch(() => { });

if (logsContainer && logsList) {
	const mediaQuery = matchMedia(desktopMediaQuery);

	const syncStream = (matches) => {
		if (matches) connectStream();
		else disconnectStream();
	};

	syncStream(mediaQuery.matches);
	mediaQuery.addEventListener("change", (event) => syncStream(event.matches));

	addEventListener("pagehide", disconnectStream);
}