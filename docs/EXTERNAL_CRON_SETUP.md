# Reliable 15-Minute External Cron Setup (`cron-job.org` / Cloudflare Worker)

## Why Needed
GitHub Actions native `schedule:` crons on free repositories are best-effort and frequently delayed or skipped for 6–22 hours during queue spikes. Configuring a free external scheduler to dispatch `workflow_dispatch` on `.github/workflows/refresh-cron.yml` guarantees consistent **15-minute** refreshes 24/7 with concurrency queueing enabled.

---

## Option A: Free `cron-job.org` Setup (Recommended, ~2 Minutes)

### 1. Create a Minimal Fine-Grained GitHub Token (PAT)
1. Open GitHub: **Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token**.
2. Token name: `sportpulse-cron-trigger`.
3. Repository access: **Only select repositories** → `BoazBerelo/SportsNews`.
4. Permissions → **Repository permissions**:
   - **Actions:** `Read and write` (leave everything else **No access**).
5. Click **Generate token** and copy the token (`github_pat_...`).

### 2. Configure the 15-Minute Cron Job on `cron-job.org`
1. Create a free account at [https://cron-job.org](https://cron-job.org) → **Create cronjob**.
2. **Title:** `SportPulse Refresh Every 15m`
3. **URL:**
   ```text
   https://api.github.com/repos/BoazBerelo/SportsNews/actions/workflows/refresh-cron.yml/dispatches
   ```
4. **Execution schedule:** Custom cron `3,18,33,48 * * * *` (every 15 minutes at off-peak minutes `:03/:18/:33/:48` — **avoid `:00`**, when global cron traffic causes transient Gemini HTTP `503` spikes).
5. Under **Advanced** tab:
   - **Request method:** `POST`
   - **Headers:**
     - `Authorization`: `Bearer github_pat_YOUR_TOKEN_HERE`
     - `Accept`: `application/vnd.github+json`
     - `X-GitHub-Api-Version`: `2022-11-28`
     - `User-Agent`: `SportPulse-Cron-Trigger`
     - `Content-Type`: `application/json`
   - **Request body:**
     ```json
     {"ref":"main"}
     ```
6. Save and click **Test run** → GitHub returns **HTTP 204 No Content**, which immediately queues `Auto-Refresh Sports Feeds & Stories` (`workflow_dispatch`).

---

## Option B: Cloudflare Worker Cron Trigger (Optional Serverless Alternative)

Deploy a tiny Worker with `triggers = { crons = ["3,18,33,48 * * * *"] }` (off-peak minutes to avoid `:00` global API bursts) and secret `GITHUB_PAT`:

```js
export default {
  async scheduled(_event, env) {
    const res = await fetch(
      "https://api.github.com/repos/BoazBerelo/SportsNews/actions/workflows/refresh-cron.yml/dispatches",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${env.GITHUB_PAT}`,
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
          "User-Agent": "SportPulse-Cloudflare-Cron",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ ref: "main" }),
      }
    );
    if (!res.ok) {
      throw new Error(`Dispatch failed: ${res.status}`);
    }
  },
};
```
