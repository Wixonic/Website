import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { access } from "node:fs/promises";
import { createRequire } from "node:module";
import { isIP } from "node:net";
import { pathToFileURL } from "node:url";

import { config } from "../../../Server/src/config.ts";
import type { Handler, Logger } from "../../../Server/src/main.ts";
import { secrets } from "../../../Server/src/secrets.ts";

type LogLevel = "info" | "warn" | "error" | "debug";

interface LogEntry {
	id: number;
	ts: number;
	level: LogLevel;
	source: string;
	message: string;
}

interface EventTemplate {
	level: LogLevel;
	source: string;
	message: string;
}

interface GeoIpReader {
	get(ip: string): { country?: { iso_code?: string } } | null;
}

const maxHistory = 50;
const heartbeatInterval = 25_000;
const viewRateLimit = 0;

const allowedEvents: Record<string, EventTemplate> = {
	"flow.discord_mirror": { level: "info", source: "FLow", message: "Message mirrored from Discord" },
	"flow.message": { level: "info", source: "FLow", message: "Message sent" },
	"flow.account_created": { level: "info", source: "FLow", message: "A new account has been created" },
	"flow.attachment": { level: "info", source: "FLow", message: "Attachment sent" },
	"flow.gif": { level: "info", source: "FLow", message: "GIF sent" },
	"flow.video": { level: "info", source: "FLow", message: "Video sent" },
	"flow.voice": { level: "info", source: "FLow", message: "Voice message sent" },
	"flow.audio": { level: "info", source: "FLow", message: "Audio file sent" },
	"flow.presence.offline": { level: "info", source: "FLow", message: "A user went offline" },
	"flow.presence.online": { level: "info", source: "FLow", message: "A user went online" },
	"flow.presence.idle": { level: "info", source: "FLow", message: "A user went idle" },
	"flow.presence.dnd": { level: "info", source: "FLow", message: "A user asked not to be disturbed" }
};

const encoder = new TextEncoder();
const rateLimitSalt = randomBytes(32);
const recentViews = new Map<string, number>();
const clients = new Set<ReadableStreamDefaultController<Uint8Array>>();
const history: LogEntry[] = [];
const regionNames = new Intl.DisplayNames(["en"], { type: "region" });

let nextId = 1;
let geoIpReader: GeoIpReader | null = null;
let geoIpLoaded = false;

const loadGeoIp = async (logger: Logger): Promise<GeoIpReader | null> => {
	if (geoIpLoaded) return geoIpReader;
	geoIpLoaded = true;

	const dbPath = secrets.logs.geoipPath;
	if (!dbPath) {
		logger.warn("GeoIP database path is not configured.");
		return null;
	}

	try {
		await access(dbPath);
	} catch (error) {
		logger.warn(`GeoIP database file not found or inaccessible at "${dbPath}":`, error);
		return null;
	}

	try {
		const require = createRequire(new URL("../../../Server/src/main.ts", import.meta.url));
		const maxmind = await import(pathToFileURL(require.resolve("maxmind")).href) as { open: (path: string) => Promise<GeoIpReader> };
		geoIpReader = await maxmind.open(dbPath);
		return geoIpReader;
	} catch (error) {
		logger.warn(`Failed to load GeoIP database at "${dbPath}":`, error);
		return null;
	}
};

const isPrivateOrLocalIp = (ip: string): boolean => {
	if (!ip || ip === "localhost" || ip === "::1") return true;
	if (ip.startsWith("127.") || ip.startsWith("10.") || ip.startsWith("192.168.")) return true;
	if (ip.startsWith("172.")) {
		const secondOctet = parseInt(ip.split(".")[1] ?? "", 10);
		if (secondOctet >= 16 && secondOctet <= 31) return true;
	}
	return ip.startsWith("fc") || ip.startsWith("fd") || ip.startsWith("fe80:");
};

const codeToFlag = (code: string): string => {
	if (code.length !== 2) return "";
	return String.fromCodePoint(code.charCodeAt(0) + 127397, code.charCodeAt(1) + 127397);
};

const resolveCountry = async (logger: Logger, ip: string): Promise<string> => {
	if (isPrivateOrLocalIp(ip)) return "Local";
	if (isIP(ip) === 0) {
		logger.debug(`Could not resolve country for invalid IP "${ip}".`);
		return "Unknown";
	}

	const reader = await loadGeoIp(logger);
	if (!reader) return "Unknown";

	try {
		const code = reader.get(ip)?.country?.iso_code?.toUpperCase();
		if (!code) {
			logger.debug(`IP "${ip}" not found in GeoIP database.`);
			return "Unknown";
		}

		const name = regionNames.of(code) ?? code;
		const flag = codeToFlag(code);
		return flag ? `${flag} ${name}` : name;
	} catch (error) {
		logger.debug(`Failed to look up IP "${ip}" in GeoIP database:`, error);
		return "Unknown";
	}
};

const hashIp = (ip: string): string => createHmac("sha256", rateLimitSalt).update(ip).digest("hex");

const isViewRateLimited = (ip: string): boolean => {
	if (viewRateLimit <= 0) return false;

	const now = Date.now();
	for (const [key, expiresAt] of recentViews) {
		if (expiresAt <= now) recentViews.delete(key);
	}

	const hashed = hashIp(ip || "unknown");
	const expiresAt = recentViews.get(hashed);
	if (expiresAt && expiresAt > now) return true;

	recentViews.set(hashed, now + viewRateLimit);
	return false;
};

const formatSseEvent = (event: string, data: unknown): Uint8Array => {
	return encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
};

const broadcastRaw = (payload: Uint8Array): void => {
	for (const controller of clients) {
		try {
			controller.enqueue(payload);
		} catch {
			clients.delete(controller);
		}
	}
};

const broadcastWatching = (): void => {
	broadcastRaw(formatSseEvent("watching", { count: clients.size }));
};

const pushLog = (level: LogLevel, source: string, message: string): void => {
	const entry: LogEntry = {
		id: nextId++,
		ts: Date.now(),
		level,
		source,
		message
	};

	history.push(entry);
	if (history.length > maxHistory) history.splice(0, history.length - maxHistory);

	broadcastRaw(formatSseEvent("log", entry));
};

const tokensMatch = (provided: string, expected: string): boolean => {
	const providedBuffer = Buffer.from(provided);
	const expectedBuffer = Buffer.from(expected);
	if (providedBuffer.length !== expectedBuffer.length) return false;
	return timingSafeEqual(providedBuffer, expectedBuffer);
};

const handleStream = (request: Request): Response => {
	let streamController: ReadableStreamDefaultController<Uint8Array> | null = null;
	let heartbeat: NodeJS.Timeout | null = null;

	const cleanup = () => {
		if (heartbeat) {
			clearInterval(heartbeat);
			heartbeat = null;
		}
		if (streamController && clients.delete(streamController)) broadcastWatching();
	};

	const stream = new ReadableStream<Uint8Array>({
		start(controller) {
			streamController = controller;
			clients.add(controller);

			controller.enqueue(formatSseEvent("history", history));
			broadcastWatching();

			heartbeat = setInterval(() => {
				try {
					controller.enqueue(encoder.encode(": ping\n\n"));
				} catch {
					cleanup();
				}
			}, heartbeatInterval);

			request.signal.addEventListener("abort", cleanup, { once: true });
		},
		cancel() {
			cleanup();
		}
	});

	return new Response(stream, {
		status: 200,
		headers: {
			"Content-Type": "text/event-stream; charset=utf-8",
			"Cache-Control": "no-cache, no-transform",
			"Connection": "keep-alive",
			"X-Accel-Buffering": "no"
		}
	});
};

const handleView = async (logger: Logger, request: Request): Promise<Response> => {
	const ip = request.headers.get("x-client-ip") ?? "";
	if (isViewRateLimited(ip)) return new Response(null, { status: 204 });

	const country = await resolveCountry(logger, ip);
	pushLog("info", "Website", `New view from ${country}`);
	return new Response(null, { status: 204 });
};

const handleEvent = async (request: Request): Promise<Response> => {
	const expectedToken = secrets.logs.eventToken;
	if (!expectedToken) return new Response("Service Unavailable", { status: 503 });

	const authHeader = request.headers.get("authorization") ?? "";
	const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
	if (!token || !tokensMatch(token, expectedToken)) return new Response("Unauthorized", { status: 401 });

	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return new Response("Bad Request", { status: 400 });
	}

	const eventKey = typeof body === "object" && body !== null && "event" in body ? (body as { event?: unknown }).event : undefined;
	if (typeof eventKey !== "string" || !Object.hasOwn(allowedEvents, eventKey)) return new Response("Unknown event", { status: 400 });

	const template = allowedEvents[eventKey];
	if (template) pushLog(template.level, template.source, template.message);

	return new Response(null, { status: 204 });
};

export const handler: Handler = {
	domain: config.isDevEnvironment ? "localhost:1200" : "server.wixonic.fr",
	origin: "*",
	path: "/logs/*",
	handle: async (logger: Logger, request: Request): Promise<Response> => {
		const url = new URL(request.url);
		const pathname = url.pathname.endsWith("/") && url.pathname.length > 1 ? url.pathname.slice(0, -1) : url.pathname;

		if (pathname === "/logs/stream" && request.method === "GET") return handleStream(request);
		if (pathname === "/logs/view" && request.method === "POST") return handleView(logger, request);
		if (pathname === "/logs/event" && request.method === "POST") return handleEvent(request);

		return new Response("Not Found", { status: 404 });
	}
};