import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_OUTPUT_DIR = path.resolve(
  process.cwd(),
  'tests',
  'fixtures',
  'hls-multi',
);

const REQUIRED_FILES = [
  'master.m3u8',
  'stream_1080p.m3u8',
  'stream_720p.m3u8',
  'stream_480p.m3u8',
  'stream_360p.m3u8',
  'stream_English.m3u8',
  'stream_Hindi.m3u8',
  'seg_1080p_005.ts',
  'subs.m3u8',
  'subs.vtt',
];

function isRealFfmpeg(candidate: string): boolean {
  try {
    const res = spawnSync(candidate, ['-version'], {
      encoding: 'utf8',
      timeout: 5000,
      windowsHide: true,
    });
    return (
      res.status === 0 &&
      typeof res.stdout === 'string' &&
      res.stdout.includes('ffmpeg version')
    );
  } catch {
    return false;
  }
}

function findFfmpegExecutable(): string {
  const candidates: string[] = [];

  if (process.env.FFMPEG_PATH) {
    candidates.push(process.env.FFMPEG_PATH);
  }
  candidates.push('ffmpeg');

  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA;
    if (localAppData) {
      candidates.push(
        path.join(localAppData, 'Microsoft', 'WinGet', 'Links', 'ffmpeg.exe'),
      );
      const pkgsDir = path.join(localAppData, 'Microsoft', 'WinGet', 'Packages');
      if (fs.existsSync(pkgsDir)) {
        for (const entry of fs.readdirSync(pkgsDir)) {
          if (entry.toLowerCase().includes('ffmpeg')) {
            const subDir = path.join(pkgsDir, entry);
            try {
              for (const child of fs.readdirSync(subDir)) {
                const binPath = path.join(subDir, child, 'bin', 'ffmpeg.exe');
                if (fs.existsSync(binPath)) {
                  candidates.push(binPath);
                }
              }
            } catch {
              // ignore unreadable directories
            }
          }
        }
      }
    }
    candidates.push('C:\\ffmpeg\\bin\\ffmpeg.exe');
  }

  for (const candidate of candidates) {
    if (isRealFfmpeg(candidate)) {
      return candidate;
    }
  }

  throw new Error(
    'Unable to locate a working ffmpeg binary on PATH or standard install locations. Set FFMPEG_PATH to a valid ffmpeg executable.',
  );
}

function hasCompleteFixture(outputDir: string): boolean {
  if (!REQUIRED_FILES.every((file) => fs.existsSync(path.join(outputDir, file)))) {
    return false;
  }
  try {
    const master = fs.readFileSync(path.join(outputDir, 'master.m3u8'), 'utf8');
    return (
      master.includes('RESOLUTION=1920x1080') &&
      master.includes('RESOLUTION=1280x720') &&
      master.includes('RESOLUTION=854x480') &&
      master.includes('RESOLUTION=640x360') &&
      master.includes('TYPE=AUDIO') &&
      master.includes('NAME="English"') &&
      master.includes('NAME="Hindi"') &&
      master.includes('TYPE=SUBTITLES') &&
      master.includes('SUBTITLES="subs"')
    );
  } catch {
    return false;
  }
}

function patchMasterPlaylist(masterContent: string): string {
  const lines = masterContent
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.trimEnd());

  const subtitleMediaLine =
    '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="English",DEFAULT=YES,AUTOSELECT=YES,FORCED=NO,LANGUAGE="en",URI="subs.m3u8"';

  const outputLines: string[] = [];
  let insertedSubtitleMedia = false;

  for (const line of lines) {
    if (!line) {
      continue;
    }

    if (line.startsWith('#EXT-X-MEDIA:TYPE=SUBTITLES')) {
      continue;
    }

    if (line.startsWith('#EXT-X-MEDIA:TYPE=AUDIO')) {
      let updatedAudio = line;
      if (
        updatedAudio.includes('LANGUAGE="en"') ||
        updatedAudio.includes('URI="stream_English.m3u8"')
      ) {
        updatedAudio = updatedAudio.replace(/NAME="[^"]*"/, 'NAME="English"');
      } else if (
        updatedAudio.includes('LANGUAGE="hi"') ||
        updatedAudio.includes('URI="stream_Hindi.m3u8"')
      ) {
        updatedAudio = updatedAudio.replace(/NAME="[^"]*"/, 'NAME="Hindi"');
      }
      if (!updatedAudio.includes('AUTOSELECT=')) {
        updatedAudio = `${updatedAudio},AUTOSELECT=YES`;
      }
      outputLines.push(updatedAudio);
      continue;
    }

    if (line.startsWith('#EXT-X-STREAM-INF:')) {
      if (!insertedSubtitleMedia) {
        outputLines.push(subtitleMediaLine);
        insertedSubtitleMedia = true;
      }
      const updated = line.includes('SUBTITLES=')
        ? line
        : `${line},SUBTITLES="subs"`;
      outputLines.push(updated);
      continue;
    }

    outputLines.push(line);
  }

  if (!insertedSubtitleMedia) {
    outputLines.push(subtitleMediaLine);
  }

  return `${outputLines.join('\n')}\n`;
}

export async function ensureMultiResHlsFixture(
  outputDir: string = DEFAULT_OUTPUT_DIR,
): Promise<string> {
  const masterPath = path.join(outputDir, 'master.m3u8');
  if (hasCompleteFixture(outputDir)) {
    return masterPath;
  }

  const ffmpegBin = findFfmpegExecutable();
  const stageDir = `${outputDir}.tmp-${process.pid}`;
  fs.rmSync(stageDir, { recursive: true, force: true });
  fs.mkdirSync(stageDir, { recursive: true });

  try {
    const ffmpegArgs = [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=1920x1080:rate=15',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=48000',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=660:sample_rate=48000',
      '-filter_complex',
      '[0:v]split=4[v0src][v1src][v2src][v3src];[v0src]scale=1920:1080[v0];[v1src]scale=1280:720[v1];[v2src]scale=854:480[v2];[v3src]scale=640:360[v3]',
      '-map',
      '[v0]',
      '-map',
      '[v1]',
      '-map',
      '[v2]',
      '-map',
      '[v3]',
      '-map',
      '1:a',
      '-map',
      '2:a',
      '-t',
      '12',
      '-c:v',
      'libx264',
      '-profile:v',
      'main',
      '-level:v',
      '4.0',
      '-pix_fmt',
      'yuv420p',
      '-preset',
      'veryfast',
      '-x264-params',
      'cabac=1',
      '-g',
      '30',
      '-keyint_min',
      '30',
      '-sc_threshold',
      '0',
      '-r',
      '15',
      '-b:v:0',
      '3500k',
      '-maxrate:v:0',
      '3800k',
      '-bufsize:v:0',
      '5000k',
      '-b:v:1',
      '1800k',
      '-maxrate:v:1',
      '2000k',
      '-bufsize:v:1',
      '3000k',
      '-b:v:2',
      '900k',
      '-maxrate:v:2',
      '1000k',
      '-bufsize:v:2',
      '1500k',
      '-b:v:3',
      '450k',
      '-maxrate:v:3',
      '500k',
      '-bufsize:v:3',
      '800k',
      '-c:a',
      'aac',
      '-ar',
      '48000',
      '-b:a',
      '96k',
      '-f',
      'hls',
      '-hls_time',
      '2',
      '-hls_playlist_type',
      'vod',
      '-hls_segment_type',
      'mpegts',
      '-hls_segment_filename',
      'seg_%v_%03d.ts',
      '-master_pl_name',
      'master.m3u8',
      '-var_stream_map',
      'v:0,agroup:aud,name:1080p v:1,agroup:aud,name:720p v:2,agroup:aud,name:480p v:3,agroup:aud,name:360p a:0,agroup:aud,language:en,name:English,default:yes a:1,agroup:aud,language:hi,name:Hindi,default:no',
      'stream_%v.m3u8',
    ];

    execFileSync(ffmpegBin, ffmpegArgs, {
      cwd: stageDir,
      stdio: 'pipe',
      windowsHide: true,
    });

    const vttContent = [
      'WEBVTT',
      '',
      '00:00:00.000 --> 00:00:06.000',
      'FreeDish Multi-Resolution Test Signal (1080p/720p/480p/360p)',
      '',
      '00:00:06.000 --> 00:00:12.000',
      'Dual Audio: English & Hindi | WebVTT Captions Active',
      '',
    ].join('\n');

    const subsPlaylist = [
      '#EXTM3U',
      '#EXT-X-VERSION:3',
      '#EXT-X-TARGETDURATION:12',
      '#EXT-X-MEDIA-SEQUENCE:0',
      '#EXT-X-PLAYLIST-TYPE:VOD',
      '#EXTINF:12.000,',
      'subs.vtt',
      '#EXT-X-ENDLIST',
      '',
    ].join('\n');

    fs.writeFileSync(path.join(stageDir, 'subs.vtt'), vttContent, 'utf8');
    fs.writeFileSync(path.join(stageDir, 'subs.m3u8'), subsPlaylist, 'utf8');

    const rawMaster = fs.readFileSync(path.join(stageDir, 'master.m3u8'), 'utf8');
    fs.writeFileSync(
      path.join(stageDir, 'master.m3u8'),
      patchMasterPlaylist(rawMaster),
      'utf8',
    );

    fs.rmSync(outputDir, { recursive: true, force: true });
    fs.mkdirSync(path.dirname(outputDir), { recursive: true });
    fs.renameSync(stageDir, outputDir);

    if (!hasCompleteFixture(outputDir)) {
      throw new Error(`Generated HLS fixture in ${outputDir} is incomplete.`);
    }

    return masterPath;
  } catch (err) {
    fs.rmSync(stageDir, { recursive: true, force: true });
    throw err;
  }
}

const isDirectEntry =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectEntry) {
  const outputDir = process.argv[2]
    ? path.resolve(process.argv[2])
    : DEFAULT_OUTPUT_DIR;
  ensureMultiResHlsFixture(outputDir)
    .then((masterPath) => {
      console.log(`HLS fixture ready: ${masterPath}`);
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
