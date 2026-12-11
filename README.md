# yt essentials

Paste a YouTube link and download the thumbnail, title, description, a timestamped transcript and commented questions with their replies as one ZIP. No API key, no account, no server-side storage.

Built for the Cloudflare free tier: one Worker serves the UI and the small API proxy, and the ZIP is assembled in the browser.

## Run locally

```sh
npm install
npm run dev
```

Open `http://localhost:8787`.

## Deploy

```sh
npm run deploy
```

Wrangler will ask you to log in once. The Worker serves `public/` as static assets and handles `/api/*` routes itself. No environment variables or secrets are required.

## What it does

1. The browser sends the video URL to `GET /api/video?url=…&lang=…`.
2. The Worker calls YouTube's public player endpoint with an Android client context and no API key. That response carries the title, description, duration, and available caption tracks.
3. If a caption track exists, the Worker fetches its timed text and parses each cue into `{ startMs, durMs, text }`.
4. Separately, `GET /api/comments?url=…&channel=…` calls YouTube's internal `next` endpoint for the first two pages of comments. Threads are checked in question-first order; a comment is kept only if the video's publisher replied to it, and only the publisher's own replies are included.
5. The browser fetches the thumbnail directly from `i.ytimg.com` (with `/api/thumb` as a fallback), builds the files with `fflate`, and downloads the ZIP.

The archive can contain:

| File | Content |
| --- | --- |
| `thumbnail.jpg` | Highest-resolution thumbnail available |
| `title.txt` | Video title |
| `description.txt` | Full video description |
| `transcript.txt` | Plain text with `[hh:mm:ss]` timestamps |
| `transcript.srt` | SubRip cues, usable in video players |
| `qa.txt` | Questions with answers from the video publisher, and nothing else |

Choose the transcript language from the dropdown after extraction. If a video has no captions or no publisher answers, the other files still download. Q&A is best effort: up to ~40 top comments and 8 reply threads are checked, question-like comments first, and YouTube can hide or block comments from a server address.

## Why no YouTube Data API

The official API has no transcript endpoint for third-party videos, and `captions.download` only works for videos you own. This project reads the same public player and timed-text data the YouTube web player uses. That makes it free, but it also means the endpoints are unofficial and can change. Results are cached in the Worker cache for six hours to keep request counts low.

## Limits and caveats

- Cloudflare Workers free: 100,000 requests per day, 10 ms CPU per request, 50 subrequests per request. Metadata and captions use about two subrequests; Q&A adds up to about ten, and caps keep it inside the free tier.
- YouTube may rate-limit a data center IP and ask for a bot check. The Worker then tries an iOS client, then the watch page, then oEmbed. If only text details survive, the result is marked as limited so the transcript is never reported as complete. If everything is blocked, the UI says so and offers a retry.
- Auto-generated captions can contain recognition errors; the UI labels those tracks.
- Use this for your own videos or fair personal use. Redistributing other people's transcripts or copyrighted material is not covered here.

## Layout

```
worker/index.js      API proxy, parsing, caching
public/index.html    the workbench
public/styles.css    Hallmark Rim theme, tokens and base rules imported
public/app.js        fetch, states, transcript formatting, ZIP assembly
public/vendor/       vendored fflate
wrangler.jsonc       Worker + static assets config
```
