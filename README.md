# Margin: read anything

Live: https://read.byditorsstudio.shop (also https://pagewise-reader-three.vercel.app)

A free reader for phone and computer, installable as a PWA. It opens PDF, EPUB, CBZ/CBR/CB7/CBT, ZIP/RAR/7Z/TAR, images and image folders, TXT, Markdown, HTML and FB2.

- Library with progress, last position, shelves (reading, want to read, finished, favourites), search and sort
- Reader with page-flip spreads for PDF and comics, reflowing pages for EPUB and text
- Meaning tool: tap any word for its meaning in Hindi or another language, with definitions, the sentence it came from and a Words list
- Highlighter in five colours, pinned notes, bookmarks, search inside the book, notes export, reading ruler
- Listen to any PDF or text book: 21 natural voices (17 women, 4 men, English and Hindi) that run on the device, offline after one download
- Background sounds while reading or listening: rain, waves, campfire and five more, on seamless loops, offline once played
- Share a highlight as a picture (story or square), and a year-in-books card
- Every highlight from every book on one searchable page
- Word practice: the words you looked up come back at growing gaps
- Finish-by dates that say how far to read today, a yearly book goal, and pages that turn by themselves
- Draw on PDF, comic and picture pages with pens, a highlighter and an eraser; works with a stylus
- Trim white page margins so PDF text is bigger, see every page as a small picture, go to a page number
- Translate a selected passage; speed reading, one word at a time
- Shelves of your own, pasted text as a book, and a way back after every jump
- Reading goal, streaks and a 16-week activity map
- Free books from Project Gutenberg, Open Library and the Internet Archive
- Sign in with Google, email and password, or read as a guest; signed-in libraries sync through Supabase

No build step: it is static files. `index.html` is the entry; libraries are vendored in `lib/`.

## Run locally

```
python3 -m http.server 8765
```

Then open http://localhost:8765.

## Backend

Supabase project `pagewise-reader`. The Edge Function sources are in `supabase/functions/`:

- `signup`: creates email accounts without a confirmation email
- `book-proxy`: fetches catalogue results and book files from the three free libraries only

## Google sign-in setup

1. Google Cloud Console → APIs & Services → Credentials → Create OAuth client ID (Web application).
2. Authorised redirect URI: `https://pnwwqganoobxckmkjyvt.supabase.co/auth/v1/callback`.
3. Supabase dashboard → Authentication → Sign In / Providers → Google: paste the client ID and secret, enable.
4. Supabase dashboard → Authentication → URL Configuration: set Site URL to `https://read.byditorsstudio.shop` and add `https://read.byditorsstudio.shop/**` and `https://pagewise-reader-three.vercel.app/**` to Redirect URLs.

## Android app

`android/` is a Trusted Web Activity: a small Android app that opens the live site full screen in Chrome (no address bar), so sign-in, books and updates are the same as on the web. GitHub Actions (`.github/workflows/android.yml`) builds and signs it on every change under `android/` and publishes it on the Releases page.

- Download: https://pagewise-reader-three.vercel.app/Margin.apk (also `/Margin.apk` on the custom domain). Android 7.0 or newer.
- The signed APK is the file `Margin.apk` at the root of this repository, so Vercel serves it with the site.
- To sign builds automatically, add the repository secrets `ANDROID_KEYSTORE_B64` and `ANDROID_KEYSTORE_PASSWORD`; the workflow then publishes each build on the Releases page too. Without them it leaves an unsigned build in a draft release. Keep the same key forever: a different key means phones cannot update the app over the old one.
- `.well-known/assetlinks.json` holds the key's SHA-256 fingerprint; it is what lets Android show the site without the browser bar.
- Share → Margin: PDFs, EPUBs and comics shared from WhatsApp, Files or Drive open straight in the reader (web `share_target` in `manifest.webmanifest`, caught by `sw.js`; the app declares the same target in `AndroidManifest.xml`).
- The Back button closes the open panel or word card first, then the book, then the app.
- iPhone: open the site in Safari → Share → Add to Home Screen. (An App Store app needs a paid Apple developer account.)

## Deploys

The Vercel project `pagewise-reader` (team byditors) is linked to this repository: every push to `main` goes live. The custom domain needs a DNS record at GoDaddy: CNAME `read` → `cname.vercel-dns.com`.
