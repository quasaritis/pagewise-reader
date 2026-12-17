# Margin: read anything

A free reader for phone and computer, installable as a PWA. It opens PDF, EPUB, CBZ/CBR/CB7/CBT, ZIP/RAR/7Z/TAR, images and image folders, TXT, Markdown, HTML and FB2.

- Library with progress, last position, shelves (reading, want to read, finished, favourites), search and sort
- Reader with page-flip spreads for PDF and comics, reflowing pages for EPUB and text
- Highlighter in five colours, pinned notes, bookmarks, search inside the book, notes export, read aloud, reading ruler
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
4. Supabase dashboard → Authentication → URL Configuration: set Site URL to the deployed URL and add it to Redirect URLs.
