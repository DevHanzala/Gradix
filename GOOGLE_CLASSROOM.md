# Google Classroom integration: setup guide

This is a from-scratch, beginner-friendly walkthrough of turning on the optional Google Classroom
integration. If you skip all of this, Gradix works exactly as before — `GOOGLE_CLIENT_ID` empty hides
every Classroom button and page.

## What it does, in one paragraph

An instructor connects their own Google account (once, from **Profile**). From then on they can import a
Google Classroom course as a Gradix group (matching students by email), post a Gradix assessment as
Classroom coursework, and send scores back as Classroom grades. Nothing about this touches Gradix's exam
rules — Classroom only ever sees a link to the assessment and, later, a grade.

## 1. Create a Google Cloud project

1. Go to [console.cloud.google.com](https://console.cloud.google.com) and sign in with any Google account
   (it does not need to be a school account for setup — only for actually using the feature).
2. Top bar > the project dropdown > **New Project**. Give it any name (e.g. "Gradix Classroom") and
   create it. Wait for the notification that it's ready, then make sure it's selected in the top bar.

## 2. Enable the Google Classroom API

1. Left menu (or search bar) > **APIs & Services > Library**.
2. Search for **Google Classroom API** and open it.
3. Click **Enable**.

## 3. Configure the OAuth consent screen

1. **APIs & Services > OAuth consent screen**.
2. User type: **External** (unless your school uses Google Workspace and you choose **Internal**).
3. Fill in the app name (e.g. "Gradix"), your email as support contact, and a developer contact email.
4. **Scopes**: click **Add or remove scopes** and add these six (search by name, or paste the full URL):
   - `.../auth/classroom.courses.readonly`
   - `.../auth/classroom.rosters.readonly`
   - `.../auth/classroom.profile.emails`
   - `.../auth/classroom.coursework.students`
   - `openid`
   - `.../auth/userinfo.email`
5. **Test users**: while the app is in "Testing" (the default, see the warning below), add the Google
   email of every teacher who will connect Gradix to their Classroom account. Anyone not on this list gets
   a "Google hasn't verified this app" block screen, not just a warning.

## 4. Create the OAuth client

1. **APIs & Services > Credentials > Create Credentials > OAuth client ID**.
2. Application type: **Web application**.
3. **Authorized redirect URIs**: add your Gradix API's callback URL exactly. For local development this
   is `http://localhost:5001/api/integrations/google-classroom/callback`; in production use your real API
   base URL with the same path, e.g. `https://api.your-domain.com/api/integrations/google-classroom/callback`.
   **This path is fixed in Gradix's code** — if you ever change it in `backend/routes/googleClassroomRoutes.js`
   you must update it here too, and the person who asked for this integration said they must be told first.
4. Create it, then copy the **Client ID** and **Client secret** shown.

## 5. Set Gradix's environment variables

In `backend/.env` (never commit this file):

```bash
GOOGLE_CLIENT_ID=<the Client ID from step 4>
GOOGLE_CLIENT_SECRET=<the Client secret from step 4>
GOOGLE_REDIRECT_URI=http://localhost:5001/api/integrations/google-classroom/callback   # must match step 4 exactly
TOKEN_ENCRYPTION_KEY=<a 32-byte hex string — see below>
```

Generate `TOKEN_ENCRYPTION_KEY` once, with:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

This key encrypts every stored Google token at rest (AES-256-GCM). Keep it secret and back it up —
losing it means every connected teacher must reconnect; changing it has the same effect.

Restart the backend. `GET /api/integrations/google-classroom/enabled` should now report `{"enabled": true}`,
and instructors will see a **Google Classroom** card on their Profile page.

## 6. The 7-day token limit while "Testing" (important)

While your OAuth consent screen's **Publishing status** is **Testing** (the default, and where Google puts
every new app), Google Classroom refresh tokens for that app **expire after 7 days**, even though Gradix
asked for offline, long-lived access. After 7 days a connected teacher's connection will show "needs
reconnecting" and they just reconnect — no data is lost, but it is an extra click every week during
development/testing. This is a Google limit, not a Gradix bug.

## 7. Going to production: app verification

To remove the 7-day limit and the test-user allowlist (so any teacher at your school can connect without
being added by hand), move the OAuth consent screen to **In production**. Because the scopes above are
"sensitive" (Classroom data), Google requires:

- A privacy policy URL (Gradix's own `/privacy` page works) and a homepage URL.
- A short demo video showing the OAuth flow and what each scope is used for.
- Google's review, which can take **several days to a few weeks**.

Until that review completes, stay on **Testing** and add every teacher who will use the feature as a test
user (step 3). This is the normal path for a school piloting the integration before a full rollout.

## Troubleshooting

- **"Error 400: redirect_uri_mismatch"** — `GOOGLE_REDIRECT_URI` in `.env` does not exactly match an
  Authorized redirect URI on the OAuth client (step 4). They must match character-for-character, including
  `http` vs `https` and any trailing slash.
- **"Access blocked: this app's request is invalid" / Google hasn't verified this app** — the signed-in
  Google account is not on the test users list (step 3), or a scope is missing from the consent screen.
- **A teacher's connection keeps needing reconnection** — almost always the 7-day Testing-mode limit
  above; it stops once the app is verified and published.
- **Importing a course finds 0 students** — Classroom only returns *students*, not co-teachers; make sure
  the course actually has students enrolled in Google Classroom itself.
