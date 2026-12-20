#!/usr/bin/env node
import { spawn } from "child_process";
import * as fsp from "fs/promises";
import path from "path";

const DEFAULT_FFMPEG_DIR = "/opt/homebrew/opt/ffmpeg-full/bin";
const DEFAULT_RESOLUTIONS = [1024, 2048, 4096];

const printHelp = () => {
	console.log(`Usage:
  node encode-video.js <input.mov> [options]

Options:
  -o, --out <dir>           Output directory (default: ./encoded/<name>)
  -n, --name <basename>     Output file base name (default: input filename)
  -r, --resolutions <list>  Comma-separated square sizes (default: 1024,2048,4096)
      --alpha               Force alpha-channel encoding (auto-detected via ffprobe)
      --no-alpha            Force opaque encoding even if input has alpha
      --hdr                 Also encode HDR 10-bit PQ variants when input is HDR (auto-detected)
      --no-hdr              Skip HDR variants
      --crf-av1 <num>       SVT-AV1 CRF (default: 24, lower = higher quality)
      --crf-hevc <num>      x265 CRF (default: 22)
      --crf-h264 <num>      x264 CRF (default: 20)
      --crf-vp9 <num>       VP9 CRF (default: 26)
      --hevc-alpha-q <num>  VideoToolbox HEVC alpha quality 0..1 (default: 0.75)
      --hevc-alpha-br <br>  VideoToolbox HEVC alpha target bitrate override (e.g. 6M)
      --preset-av1 <num>    SVT-AV1 preset -2..13 (default: 4, slower = smaller)
      --preset-x265 <name>  x265 preset (default: slow)
      --preset-x264 <name>  x264 preset (default: slow)
      --dry-run             Print commands without running ffmpeg
      --manifest            Write <out>/<name>.manifest.json for animator.js (enabled by default)
      --no-manifest         Do not write manifest JSON
      --url-prefix <url>    URL prefix used in manifest (default: {{ path.assets }}/raw/video)
  -h, --help                Show this help

Examples:
  node encode-video.js /Users/wix/Documents/Blender/Rendered/ProRes.422.HQ.mov -n intro
  node encode-video.js intro-4444.mov -n logo --out websites/assets/raw/video/logo
  node encode-video.js intro-hdr.mov -n hero --resolutions 1024,2048,4096 --dry-run
`);
};

const parseArgs = (argv) => {
	const args = {
		input: null,
		out: null,
		name: null,
		resolutions: [...DEFAULT_RESOLUTIONS],
		alpha: null,
		hdr: null,
		crfAv1: 24,
		crfHevc: 22,
		crfH264: 20,
		crfVp9: 26,
		hevcAlphaQ: 0.75,
		hevcAlphaBr: null,
		presetAv1: 4,
		presetX265: "slow",
		presetX264: "slow",
		dryRun: false,
		manifest: true,
		urlPrefix: "{{ path.assets }}/raw/video"
	};

	for (let i = 0; i < argv.length; i += 1) {
		const token = argv[i];
		if (token === "-h" || token === "--help") {
			printHelp();
			process.exit(0);
		} else if (token === "-o" || token === "--out") {
			args.out = argv[++i];
		} else if (token === "-n" || token === "--name") {
			args.name = argv[++i];
		} else if (token === "-r" || token === "--resolutions") {
			args.resolutions = argv[++i]
				.split(",")
				.map((v) => parseInt(v.trim(), 10))
				.filter((n) => Number.isFinite(n) && n > 0)
				.sort((a, b) => a - b);
		} else if (token === "--alpha") {
			args.alpha = true;
		} else if (token === "--no-alpha") {
			args.alpha = false;
		} else if (token === "--hdr") {
			args.hdr = true;
		} else if (token === "--no-hdr") {
			args.hdr = false;
		} else if (token === "--crf-av1") {
			args.crfAv1 = Number(argv[++i]);
		} else if (token === "--crf-hevc") {
			args.crfHevc = Number(argv[++i]);
		} else if (token === "--crf-h264") {
			args.crfH264 = Number(argv[++i]);
		} else if (token === "--crf-vp9") {
			args.crfVp9 = Number(argv[++i]);
		} else if (token === "--hevc-alpha-q") {
			args.hevcAlphaQ = Number(argv[++i]);
		} else if (token === "--hevc-alpha-br") {
			args.hevcAlphaBr = argv[++i];
		} else if (token === "--preset-av1") {
			args.presetAv1 = Number(argv[++i]);
		} else if (token === "--preset-x265") {
			args.presetX265 = argv[++i];
		} else if (token === "--preset-x264") {
			args.presetX264 = argv[++i];
		} else if (token === "--dry-run") {
			args.dryRun = true;
		} else if (token === "--manifest") {
			args.manifest = true;
		} else if (token === "--no-manifest") {
			args.manifest = false;
		} else if (token === "--url-prefix") {
			args.urlPrefix = argv[++i].replace(/\/+$/, "");
		} else if (!token.startsWith("-") && !args.input) {
			args.input = token;
		} else {
			throw new Error(`Unknown argument: ${token}`);
		}
	}

	if (!args.input) {
		throw new Error("Missing input video path. Use --help for usage.");
	}
	if (args.resolutions.length === 0) {
		throw new Error("At least one valid resolution is required.");
	}

	return args;
};

const resolveBinary = async (name) => {
	const brewPath = path.join(DEFAULT_FFMPEG_DIR, name);
	try {
		await fsp.access(brewPath);
		return brewPath;
	} catch {
		return name;
	}
};

const runCapture = (bin, args) => new Promise((resolve, reject) => {
	const child = spawn(bin, args, { stdio: ["ignore", "pipe", "pipe"] });
	let stdout = "";
	let stderr = "";
	child.stdout.on("data", (chunk) => { stdout += chunk; });
	child.stderr.on("data", (chunk) => { stderr += chunk; });
	child.on("error", reject);
	child.on("close", (code) => {
		if (code === 0) resolve({ stdout, stderr });
		else reject(new Error(`${bin} exited with code ${code}: ${stderr.trim()}`));
	});
});

const runInherit = (bin, args, label, dryRun) => {
	const pretty = `${bin} ${args.map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(" ")}`;
	if (dryRun) {
		console.log(`\n[DRY RUN] ${label}\n  ${pretty}`);
		return Promise.resolve();
	}

	console.log(`\n[Encode] ${label}`);
	return new Promise((resolve, reject) => {
		const child = spawn(bin, args, { stdio: "inherit" });
		child.on("error", reject);
		child.on("close", (code) => {
			if (code === 0) resolve();
			else reject(new Error(`Encoding failed (${label}) with exit code ${code}`));
		});
	});
};

const hasAlphaPixelFormat = (pixFmt = "") => {
	return /^(yuva|rgba|bgra|argb|abgr|ayuv|gbrap)/i.test(pixFmt);
};

const detectTransfer = (colorTransfer = "") => {
	if (colorTransfer === "smpte2084") return "pq";
	if (colorTransfer === "arib-std-b67") return "hlg";
	return "srgb";
};

const parseFps = (rate = "30/1") => {
	const [num, den] = String(rate).split("/").map(Number);
	if (num && den) return Number((num / den).toFixed(3));
	return 30;
};

const formatBytes = (bytes) => {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
};

const defaultAlphaBitrate = (size) => {
	if (size <= 1024) return "2500k";
	if (size <= 2048) return "6000k";
	return "14000k";
};

const probeVideo = async (ffprobeBin, inputPath) => {
	const { stdout } = await runCapture(ffprobeBin, [
		"-v", "quiet",
		"-print_format", "json",
		"-show_format",
		"-show_streams",
		"-select_streams", "v:0",
		inputPath
	]);
	const data = JSON.parse(stdout);
	const stream = data.streams?.[0];
	if (!stream) throw new Error(`No video stream found in ${inputPath}`);

	const pixFmt = stream.pix_fmt || "";
	const transfer = detectTransfer(stream.color_transfer);
	const isProRes4444 = stream.codec_name === "prores" && /^4444/i.test(stream.profile || "");
	const hasAlpha = hasAlphaPixelFormat(pixFmt);

	return {
		width: Number(stream.width),
		height: Number(stream.height),
		fps: parseFps(stream.avg_frame_rate || stream.r_frame_rate),
		duration: Number(data.format?.duration || stream.duration || 0),
		codec: stream.codec_name || "",
		profile: stream.profile || "",
		pixFmt,
		isProRes4444,
		hasAlpha,
		colorPrimaries: stream.color_primaries || "bt709",
		colorTransfer: stream.color_transfer || "bt709",
		colorSpace: stream.color_space || "bt709",
		transfer,
		isHdr: transfer === "pq" || transfer === "hlg"
	};
};

const probeEncodedFile = async (ffprobeBin, filePath) => {
	const stat = await fsp.stat(filePath);
	const { stdout } = await runCapture(ffprobeBin, [
		"-v", "quiet",
		"-print_format", "json",
		"-show_format",
		"-show_streams",
		"-select_streams", "v:0",
		filePath
	]);
	const data = JSON.parse(stdout);
	const stream = data.streams?.[0] || {};
	return {
		size: stat.size,
		width: Number(stream.width || 0),
		height: Number(stream.height || 0),
		bitrate: Number(stream.bit_rate || data.format?.bit_rate || 0),
		mimeCodec: stream.mime_codec_string || null
	};
};

const formatSdrFallback = (codec, size) => {
	if (codec === "av1") {
		return size >= 4096
			? 'video/mp4; codecs="av01.0.12M.10"'
			: 'video/mp4; codecs="av01.0.08M.10"';
	}
	if (codec === "hevc") {
		return size >= 4096
			? 'video/mp4; codecs="hvc1.2.4.L153.B0"'
			: 'video/mp4; codecs="hvc1.2.4.L150.B0"';
	}
	return size >= 2048
		? 'video/mp4; codecs="avc1.640033"'
		: 'video/mp4; codecs="avc1.640028"';
};

const getScaleFilter = (size, targetPixFmt) => {
	return `scale=${size}:${size}:flags=lanczos,format=${targetPixFmt}`;
};

const buildJobs = (args, info, outDir, baseName) => {
	const useAlpha = args.alpha !== null ? args.alpha : info.hasAlpha;
	const useHdr = args.hdr !== null ? args.hdr : info.isHdr;
	const jobs = [];

	if (useAlpha && useHdr) {
		console.warn("[Warn] Input looks both HDR and alpha. Native browser HDR+alpha is poorly supported; encoding alpha variants in SDR.");
	}

	const maxInputEdge = Math.max(info.width, info.height);
	const resolutions = args.resolutions.filter((size) => {
		if (size > maxInputEdge) {
			console.warn(`[Warn] Skipping ${size}px (larger than source ${maxInputEdge}px)`);
			return false;
		}
		return true;
	});

	for (const size of resolutions) {
		if (useAlpha) {
			// Chrome / Edge / Firefox / Android: WebM VP9 + alpha (yuva420p), 2-pass CRF for tight compression.
			const vp9File = path.join(outDir, `${baseName}-${size}-alpha.webm`);
			jobs.push({
				file: vp9File,
				fileName: path.basename(vp9File),
				alpha: true,
				hdr: false,
				width: size,
				height: size,
				fallbackType: 'video/webm; codecs="vp9"',
				steps: [
					{
						label: `VP9 Alpha pass 1 (${size}x${size})`,
						args: [
							"-y", "-i", args.input,
							"-an", "-sn", "-dn",
							"-vf", getScaleFilter(size, "yuva420p"),
							"-c:v", "libvpx-vp9",
							"-b:v", "0",
							"-crf", String(args.crfVp9),
							"-pix_fmt", "yuva420p",
							"-row-mt", "1",
							"-cpu-used", "2",
							"-pass", "1",
							"-passlogfile", path.join(outDir, `.vp9pass-${baseName}-${size}`),
							"-f", "null", "/dev/null"
						]
					},
					{
						label: `VP9 Alpha pass 2 (${size}x${size})`,
						args: [
							"-y", "-i", args.input,
							"-an", "-sn", "-dn",
							"-vf", getScaleFilter(size, "yuva420p"),
							"-c:v", "libvpx-vp9",
							"-b:v", "0",
							"-crf", String(args.crfVp9),
							"-pix_fmt", "yuva420p",
							"-row-mt", "1",
							"-cpu-used", "1",
							"-auto-alt-ref", "0",
							"-lag-in-frames", "25",
							"-g", String(Math.round(info.fps * 2)),
							"-pass", "2",
							"-passlogfile", path.join(outDir, `.vp9pass-${baseName}-${size}`),
							"-f", "webm",
							vp9File
						],
						cleanupPassPrefix: path.join(outDir, `.vp9pass-${baseName}-${size}`)
					}
				]
			});

			// Safari macOS / iOS: MP4 HEVC (hvc1) + alpha via Apple VideoToolbox hardware encoder.
			const hevcAlphaFile = path.join(outDir, `${baseName}-${size}-alpha.mp4`);
			const alphaBitrate = args.hevcAlphaBr || defaultAlphaBitrate(size);
			jobs.push({
				file: hevcAlphaFile,
				fileName: path.basename(hevcAlphaFile),
				alpha: true,
				hdr: false,
				width: size,
				height: size,
				fallbackType: 'video/mp4; codecs="hvc1"',
				steps: [
					{
						label: `HEVC Alpha VideoToolbox (${size}x${size}, ${alphaBitrate})`,
						args: [
							"-y", "-i", args.input,
							"-an", "-sn", "-dn",
							"-vf", getScaleFilter(size, "bgra"),
							"-c:v", "hevc_videotoolbox",
							"-profile:v", "main",
							"-alpha_quality", String(args.hevcAlphaQ),
							"-b:v", alphaBitrate,
							"-tag:v", "hvc1",
							"-movflags", "+faststart",
							hevcAlphaFile
						]
					}
				]
			});
			continue;
		}

		// --- Opaque SDR variants ---
		const av1File = path.join(outDir, `${baseName}-${size}.av1.mp4`);
		jobs.push({
			file: av1File,
			fileName: path.basename(av1File),
			alpha: false,
			hdr: false,
			width: size,
			height: size,
			fallbackType: formatSdrFallback("av1", size),
			steps: [
				{
					label: `AV1 SDR 10-bit SVT-AV1 (${size}x${size}, crf ${args.crfAv1})`,
					args: [
						"-y", "-i", args.input,
						"-an", "-sn", "-dn",
						"-vf", getScaleFilter(size, "yuv420p10le"),
						"-c:v", "libsvtav1",
						"-preset", String(args.presetAv1),
						"-crf", String(args.crfAv1),
						"-svtav1-params", "tune=0:film-grain=0",
						"-color_primaries", "bt709",
						"-color_trc", "bt709",
						"-colorspace", "bt709",
						"-movflags", "+faststart",
						av1File
					]
				}
			]
		});

		const hevcFile = path.join(outDir, `${baseName}-${size}.hevc.mp4`);
		jobs.push({
			file: hevcFile,
			fileName: path.basename(hevcFile),
			alpha: false,
			hdr: false,
			width: size,
			height: size,
			fallbackType: formatSdrFallback("hevc", size),
			steps: [
				{
					label: `HEVC SDR 10-bit x265 (${size}x${size}, crf ${args.crfHevc})`,
					args: [
						"-y", "-i", args.input,
						"-an", "-sn", "-dn",
						"-vf", getScaleFilter(size, "yuv420p10le"),
						"-c:v", "libx265",
						"-preset", args.presetX265,
						"-crf", String(args.crfHevc),
						"-tag:v", "hvc1",
						"-color_primaries", "bt709",
						"-color_trc", "bt709",
						"-colorspace", "bt709",
						"-x265-params", "colorprim=bt709:transfer=bt709:colormatrix=bt709",
						"-movflags", "+faststart",
						hevcFile
					]
				}
			]
		});

		// H.264 universal fallback: skip 4096x4096 (exceeds hardware decoder limits on most devices).
		if (size <= 2048) {
			const h264File = path.join(outDir, `${baseName}-${size}.h264.mp4`);
			jobs.push({
				file: h264File,
				fileName: path.basename(h264File),
				alpha: false,
				hdr: false,
				width: size,
				height: size,
				fallbackType: size >= 2048
					? 'video/mp4; codecs="avc1.640033"'
					: 'video/mp4; codecs="avc1.640028"',
				steps: [
					{
						label: `H.264 SDR x264 (${size}x${size}, crf ${args.crfH264})`,
						args: [
							"-y", "-i", args.input,
							"-an", "-sn", "-dn",
							"-vf", getScaleFilter(size, "yuv420p"),
							"-c:v", "libx264",
							"-preset", args.presetX264,
							"-crf", String(args.crfH264),
							"-profile:v", "high",
							"-pix_fmt", "yuv420p",
							"-color_primaries", "bt709",
							"-color_trc", "bt709",
							"-colorspace", "bt709",
							"-movflags", "+faststart",
							h264File
						]
					}
				]
			});
		}

		// --- Opaque HDR 10-bit variants (only when source is HDR PQ/HLG or forced) ---
		if (useHdr && !useAlpha) {
			const transfer = info.transfer === "hlg" ? "hlg" : "pq";
			const ffmpegTrc = transfer === "hlg" ? "arib-std-b67" : "smpte2084";
			const x265Trc = transfer === "hlg" ? "arib-std-b67" : "smpte2084";
			const hdrHevcFallback = size >= 4096
				? 'video/mp4; codecs="hvc1.2.4.L153.B0"'
				: 'video/mp4; codecs="hvc1.2.4.L150.B0"';
			const hdrAv1Fallback = size >= 4096
				? 'video/mp4; codecs="av01.0.12M.10.0.110.09.16.09.0"'
				: 'video/mp4; codecs="av01.0.08M.10.0.110.09.16.09.0"';

			const hevcHdrFile = path.join(outDir, `${baseName}-${size}-hdr.hevc.mp4`);
			jobs.push({
				file: hevcHdrFile,
				fileName: path.basename(hevcHdrFile),
				alpha: false,
				hdr: true,
				transfer,
				colorGamut: "bt2020",
				width: size,
				height: size,
				fallbackType: hdrHevcFallback,
				steps: [
					{
						label: `HEVC HDR 10-bit ${transfer.toUpperCase()} (${size}x${size}, crf ${args.crfHevc})`,
						args: [
							"-y", "-i", args.input,
							"-an", "-sn", "-dn",
							"-vf", getScaleFilter(size, "yuv420p10le"),
							"-c:v", "libx265",
							"-preset", args.presetX265,
							"-crf", String(args.crfHevc),
							"-tag:v", "hvc1",
							"-color_primaries", "bt2020",
							"-color_trc", ffmpegTrc,
							"-colorspace", "bt2020nc",
							"-x265-params", `hdr-opt=1:repeat-headers=1:colorprim=bt2020:transfer=${x265Trc}:colormatrix=bt2020nc`,
							"-movflags", "+faststart",
							hevcHdrFile
						]
					}
				]
			});

			const av1HdrFile = path.join(outDir, `${baseName}-${size}-hdr.av1.mp4`);
			jobs.push({
				file: av1HdrFile,
				fileName: path.basename(av1HdrFile),
				alpha: false,
				hdr: true,
				transfer,
				colorGamut: "bt2020",
				width: size,
				height: size,
				fallbackType: hdrAv1Fallback,
				steps: [
					{
						label: `AV1 HDR 10-bit ${transfer.toUpperCase()} (${size}x${size}, crf ${args.crfAv1})`,
						args: [
							"-y", "-i", args.input,
							"-an", "-sn", "-dn",
							"-vf", getScaleFilter(size, "yuv420p10le"),
							"-c:v", "libsvtav1",
							"-preset", String(args.presetAv1),
							"-crf", String(args.crfAv1),
							"-svtav1-params", "tune=0:film-grain=0",
							"-color_primaries", "bt2020",
							"-color_trc", ffmpegTrc,
							"-colorspace", "bt2020nc",
							"-movflags", "+faststart",
							av1HdrFile
						]
					}
				]
			});
		}
	}

	return { jobs, useAlpha, useHdr };
};

const cleanupPassLogs = async (prefix) => {
	const dir = path.dirname(prefix);
	const base = path.basename(prefix);
	try {
		const entries = await fsp.readdir(dir);
		await Promise.all(
			entries
				.filter((name) => name.startsWith(base))
				.map((name) => fsp.rm(path.join(dir, name), { force: true }))
		);
	} catch {
		// Ignore cleanup errors.
	}
};

const main = async () => {
	const args = parseArgs(process.argv.slice(2));
	const ffmpegBin = await resolveBinary("ffmpeg");
	const ffprobeBin = await resolveBinary("ffprobe");

	await fsp.access(args.input);
	const info = await probeVideo(ffprobeBin, args.input);
	const baseName = args.name || path.basename(args.input, path.extname(args.input)).replace(/[^a-zA-Z0-9_-]+/g, "-");
	const outDir = path.resolve(args.out || path.join("encoded", baseName));

	const { jobs, useAlpha, useHdr } = buildJobs(args, info, outDir, baseName);

	if (info.isProRes4444 && !info.hasAlpha && args.alpha === null) {
		console.warn("[Warn] ProRes 4444 detected without alpha pixel format (pix_fmt=%s); pass --alpha if needed.", info.pixFmt);
	}

	console.log("Source:", args.input);
	console.log(`  ${info.width}x${info.height} @ ${info.fps}fps · ${info.duration.toFixed(2)}s · ${info.codec} (${info.profile}) · ${info.pixFmt}`);
	console.log(`  Color: ${info.colorPrimaries}/${info.colorTransfer}/${info.colorSpace} · Alpha: ${info.hasAlpha} -> encode=${useAlpha} · HDR: ${info.isHdr} -> encode=${useHdr}`);
	console.log(`Output: ${outDir} (${jobs.length} files)`);

	if (!args.dryRun) {
		await fsp.mkdir(outDir, { recursive: true });
	}

	const manifestSources = [];
	const summary = [];

	for (const job of jobs) {
		for (const step of job.steps) {
			await runInherit(ffmpegBin, step.args, step.label, args.dryRun);
			if (step.cleanupPassPrefix && !args.dryRun) {
				await cleanupPassLogs(step.cleanupPassPrefix);
			}
		}

		if (!args.dryRun) {
			const probed = await probeEncodedFile(ffprobeBin, job.file);
			const extMime = path.extname(job.fileName) === ".webm" ? "video/webm" : "video/mp4";
			const type = probed.mimeCodec
				? `${extMime}; codecs="${probed.mimeCodec}"`
				: job.fallbackType;

			summary.push({
				file: job.fileName,
				size: formatBytes(probed.size),
				bitrate: probed.bitrate ? `${(probed.bitrate / 1e6).toFixed(2)} Mbps` : "n/a"
			});

			const entry = {
				src: `${args.urlPrefix}/${job.fileName}`,
				type,
				width: probed.width || job.width,
				height: probed.height || job.height,
				fps: info.fps,
				...(probed.bitrate ? { bitrate: probed.bitrate } : {})
			};
			if (job.alpha) entry.alpha = true;
			if (job.hdr) {
				entry.hdr = true;
				entry.transfer = job.transfer;
				entry.colorGamut = job.colorGamut;
			}
			manifestSources.push(entry);
		}
	}

	if (!args.dryRun) {
		console.log("\nDone:");
		for (const row of summary) {
			console.log(`  - ${row.file.padEnd(36)} ${row.size.padStart(10)}  (${row.bitrate})`);
		}

		if (args.manifest) {
			const manifestPath = path.join(outDir, `${baseName}.manifest.json`);
			const manifest = {
				id: baseName,
				...(useAlpha ? { transparent: true } : {}),
				sources: manifestSources
			};
			await fsp.writeFile(manifestPath, JSON.stringify(manifest, null, "\t") + "\n");
			console.log(`\nManifest saved to ${manifestPath}`);
		}
	}
};

main().catch((error) => {
	console.error(`\n[Error] ${error.message}`);
	process.exit(1);
});