# Reel Scheduler (Sheetson)

Deploy:
1. Create Google Sheet tab `Reels` with columns: id, video_url, caption, scheduled_at, status, media_id, error, created_at, published_at.
2. Get Sheetson API key + spreadsheet ID.
3. `npx wrangler secret put SHEETSON_API_KEY`, `SPREADSHEET_ID`, `META_ACCESS_TOKEN`, `INSTAGRAM_ACCOUNT_ID`, `AGENT_SECRET`
4. `npx wrangler deploy`
5. Dashboard at worker URL root.
EOF