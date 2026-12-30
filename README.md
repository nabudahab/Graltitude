# Graltitude

A mobile-friendly cycling calibration and climb planner. Connect Strava or import power-meter GPX rides to populate your workspace. Select several bikes, review laps and whole rides with measured power, and compare flat-ground power and climb times.

[Open Graltitude in your browser](https://graltitude.nabudahab.com/). Choose **Connect with Strava**, authorize activity access, and select a bike. The browser runs the physics model.

## Open Graltitude on Windows, macOS or Linux

1. Extract the Graltitude ZIP. Open **Strava for Windows.cmd**, **Strava for Mac.command** or **Strava for Linux.sh**. On Linux, choose **Run as a Program** if prompted. The launcher opens your browser and handles the runtime on first use. Keep its window open.
2. Select **Connect with Strava** and authorize Graltitude to read your activities. Graltitude lists recent outdoor rides with measured power and groups them by bike.
3. Choose your bike, enter your combined rider, bike and kit mass, then use **Analyze ride** or **Analyze selected bikes**. Review the laps or whole rides and check the efforts you want to use.

If the owner sent you **Graltitude-Strava.zip**, shared sign-in is configured inside it. The general GitHub ZIP uses your own Strava API application and prompts for its Client ID and Client Secret on first connect. Strava requires a subscription to register an API application. [Download the general ZIP](https://github.com/nabudahab/Graltitude/archive/refs/heads/main.zip) · [Strava developer guide](https://developers.strava.com/docs/getting-started/)

### Share your Strava application with a tester

The owner hosts the existing Graltitude API Worker once. Your friend runs the launcher on their laptop and signs in with their ordinary Strava account. The Worker stores the app secret and handles API requests. The laptop fits the model.

1. In your Strava API settings, enable the ten-athlete capacity if your app is still in single-athlete mode. Strava accepts the launcher's loopback address as a callback. The launcher forwards the authorization response to the packaged Worker for the token exchange. [Strava API settings](https://www.strava.com/settings/api) · [Strava authentication](https://developers.strava.com/docs/authentication/)
2. Use `apps/api/wrangler.shared.jsonc` for the shared Worker. Its D1 database is `graltitude-desktop-sessions`, and desktop sign-in returns to `http://127.0.0.1:4177/`. Create the database, apply its migration, deploy the Worker with the four secrets listed in the standalone Worker setup below, and register the Strava webhook.
3. From a checkout containing the committed portable app, run the following command with the HTTPS origin of your deployed Worker.

   ```sh
   npm run package:strava -- https://YOUR-WORKER.YOUR-SUBDOMAIN.workers.dev
   ```

4. Send **`dist/share/Graltitude-Strava.zip`** to your friend. It contains the committed app and a small configuration file with the public Worker URL. The desktop launcher reads that URL automatically. Test the ZIP by opening its launcher and connecting to Strava.

### Use ride files offline

Open **Graltitude.html**, choose **Import GPX ride files**, and load power-meter rides exported from the Strava website with **… → Export GPX**. Name the bike and mark group rides when importing them. Offline rides are flagged **Weather unknown**. Reopen your files after closing the app. [Strava export instructions](https://support.strava.com/en-us/articles/15401919-how-do-i-export-my-strava-data)

## Run the development version

Use Node 24 and npm.

```sh
npm ci
npm run dev
```

Open the local URL Vite prints. Use the ride title to review its laps or whole-ride effort. Enter the combined mass of rider, bike and kit for each bike. The model uses the default rolling resistance only when it cannot estimate it from the selected rides. Flat-ground power is available as soon as a bike has a fitted model. To predict a segment time, import a GPX with elevation in the prediction panel or segment planner. With Strava connected, you can also paste a segment URL or ID or choose a starred cycling segment. The planner uses the imported distance, grade and heading for every selected bike, including on segments the rider has never ridden. Each imported segment starts in still air. Choose a departure time and select **Use forecast** to apply local weather.

**Use my efforts on this segment** is on by default for Strava segments. It searches synced solo rides on the selected bikes for exact matches with measured power. Use **Load older rides** or **Load rides since** in Calibration to expand the search to older rides. The planner compares past segment times at their recorded power and historical weather. Similar wind speed, direction, gusts and wet conditions give an effort more influence. The prediction uses the bike calibration when no comparable efforts are available. Turn the option off to compare with the bike-only estimate.

```sh
npm test
npm run build
```

To regenerate the checked-in portable file after changing the app, run `npm run build:portable`.

## Run live Strava sync with the development tools

Graltitude runs the web app, API and session database on your computer. The browser runs the physics model. You need an internet connection for Strava and weather data.

1. Install Node.js 24, download and extract the Graltitude source, and open a terminal in the folder containing `package.json`. [Node.js downloads](https://nodejs.org/en/download)
2. Sign in to Strava and open **My API Application**. Use your own app or register one. Set **Authorization Callback Domain** to `127.0.0.1`. Strava requires a subscription to create an API app. Its initial single-athlete capacity is enough to test your own rides. [Strava API settings](https://www.strava.com/settings/api) · [Strava developer guide](https://developers.strava.com/docs/getting-started/)
3. Run these two commands.

   ```sh
   npm ci
   npm run ride-lab
   ```

4. On first run the launcher creates `apps/api/.dev.vars` with a local encryption key and prints its full path. Open the file in a text editor, paste your own **Client ID** and **Client Secret** into the matching lines, save, and run `npm run ride-lab` again. Keep this file on your laptop.
5. When Wrangler says **Ready**, open **http://127.0.0.1:4176/** in a browser on the same computer, select **Connect with Strava** and authorize activity access. Keep the terminal open while testing. Ctrl+C stops the app. Run `npm run ride-lab` to start it again.

**A first test with real rides**

Pick one bike and enter the combined mass of you, the bike and your kit. Open a few recent solo outdoor rides that recorded power, choose **Analyze ride**, and keep the laps or whole rides you trust checked. Look at **Flat-ground power** and **Calibration and accuracy** for that bike.

To test a prediction, leave one separate ride unchecked. Choose a steady climb from that ride on a calm day, paste its Strava segment URL under **Import segment**, and enter your recorded average watts for that segment. Turn off **Use my efforts on this segment** to validate the bike calibration. Compare the prediction in still air with your actual segment time. To share feedback, send the segment watts, predicted time and actual time.

## Deploy the web app

Select **Actions → Deploy Graltitude to Pages → Run workflow** to publish an update. The repository uses **GitHub Actions** as its Pages source. The manual workflow tests, builds, and publishes the app.

The hosted frontend uses the existing shared Worker and session database. The repository's `VITE_API_URL` Actions variable points to `https://graltitude-api.nabudahab.com/pages`. The Worker returns web sign-ins to the project URL configured in `PAGES_APP_URL`. Register `nabudahab.com` as the authorization callback domain in the Strava app settings; it covers `graltitude-api.nabudahab.com` and `encircle.nabudahab.com`. Desktop sign-ins continue through the loopback callback.

`graltitude.nabudahab.com` is the custom domain of the Pages site: a DNS-only CNAME record that points to `nabudahab.github.io`. Wrangler creates the records of the Worker's two addresses from `routes` in `apps/api/wrangler.shared.jsonc`. The desktop app and the Encircle importer use `https://graltitude-desktop-sync.graltitude.workers.dev`.

If **Connect with Strava** returns `redirect_uri invalid`, open **My API Application → Edit** in the owner's Strava account and save `nabudahab.com` in **Authorization Callback Domain**. Enter the domain alone. Run `npm run check:strava` to verify that Strava accepts the deployed callback and opens rider login. The check runs without athlete credentials. [Strava API settings](https://www.strava.com/settings/api)

## Set up a standalone API Worker for another Pages deployment

1. Register a Strava API application. Set its authorization callback domain to the hostname of your Cloudflare Worker. To connect a small group, enable the ten-athlete capacity in your Strava dashboard.
2. Authenticate Wrangler with `npx wrangler login`. Create the database with `npx wrangler d1 create graltitude` and put the returned database ID in `apps/api/wrangler.jsonc`. Set `APP_URL` to the full Pages URL with its trailing slash.
3. Apply the schema with `npx wrangler d1 migrations apply graltitude --remote --config apps/api/wrangler.jsonc`.
4. Set each Worker secret using `npx wrangler secret put NAME --config apps/api/wrangler.jsonc`. Use `STRAVA_CLIENT_ID`, `STRAVA_CLIENT_SECRET`, `TOKEN_KEY` (a base64-encoded 32-byte AES key, e.g. generated with `openssl rand -base64 32`), and `WEBHOOK_SECRET` (a random URL-safe verification token). Keep all four on the Worker.
5. Run `npm run api:deploy`. For a Pages deployment, set the GitHub repository **Actions variable** `VITE_API_URL` to the Worker HTTPS origin and rerun the Pages workflow. Only this public URL belongs in the frontend build.
6. Register the Strava webhook subscription using the callback `https://YOUR-WORKER/events/YOUR-WEBHOOK-SECRET` and the same value for its verify token. The Worker clears the server session on deauthorization. Each rider can also revoke access at Strava under **My Apps**.

For local integration use the same bindings in an ignored `apps/api/.dev.vars`, the local Vite URL for `APP_URL`, and `npx wrangler d1 migrations apply graltitude --local --config apps/api/wrangler.jsonc` before `npm run api:dev`. Set the shell variable `VITE_API_URL` to the local Worker origin when launching Vite. Strava must accept your callback host for the OAuth round trip.

## Data flow

GitHub Pages serves the UI. The Cloudflare Worker performs OAuth and fetches the signed-in athlete's activity list, gear, and detailed ride streams. The login handoff is short-lived, single-use, and bound to a verifier in the originating tab. D1 holds encrypted Strava tokens and hashed session identifiers. The browser keeps an opaque app session in session storage.

Sync lists your most recent 200 activities, newest first. **Load older rides** fetches the next 200, and **Load rides since** keeps paging back to a chosen date, pausing near Strava's 15-minute request limit. Each page uses one Strava request plus lookups for bike names not yet seen. Open a ride and choose **Analyze ride**, or analyze the selected bikes together. Ride lists refresh on demand. Calibration finds steady sections in each ride: straight (heading within 25°), constant grade (within 2%), steady pedalling without coasting, hard braking or stops, one to five minutes and at least 300 m long. Strava segment efforts that meet the same tests compete with these sections, and segments you have ridden on several analyzed rides are preferred, because the same road in other wind and at other speeds helps separate drag from rolling resistance. Each ride uses the best non-overlapping set. Rides without steady sections fall back to their recorded laps, or one whole-ride effort. Choose **Use recorded laps instead of steady sections** for planned field tests. In held-out tests on real rides, sections predicted power more accurately than laps or whole rides. Stops and long recording gaps are omitted and the effort shows how much time was modeled. Group participation, power variability, acceleration, gusts, and wet surfaces flag efforts for review. Missing measured power prevents powered calibration. Missing weather is flagged and defaults to still air only if the rider includes the effort. Weather requests use rounded coordinates and UTC times. Per-rider preferences and choices stay in the current browser. An effort overlapping a previously excluded interval stays deselected until the rider includes it. Stream data, model fits, and loaded routes live in memory.

The TypeScript engine under `packages/physics` runs inside a browser Web Worker. Each bike model uses every selected effort assigned to that bike, weighted by duration. The engine sums aerodynamic, rolling, climbing and kinetic work over the recorded samples. It uses the mass you entered and assumes 97.5% crank-to-wheel efficiency. When the data cannot separate rolling resistance from drag, the engine uses the bike's default Crr. CdA and Crr are chosen so that each effort's recorded power best predicts its recorded speed, the same direction the planner works in. Fitting the other way (predicting power from speed) underestimates drag, because wind, surface and position move speed in ways the model cannot see. An implausible CdA makes the model unavailable. To measure error, the engine temporarily leaves out each ride, fits the other rides and predicts the omitted ride's speeds from its power. The accuracy count includes each ride it could check this way. It also compares predicted and observed times on qualifying steady climbs.

Segment simulation uses quasi-steady speeds over distance, speed limits through corners and at each bike's usual top descending speed, and a forecast sampled near the start, middle and end at departure time. The planner works both ways: enter a target power to predict the time, or a target time to solve for the steady power needed. Displayed ranges apply the average held-out **speed** error from the ride checks. Probabilistic prediction intervals and automatic mass fitting need further work.

[Strava API documentation](https://developers.strava.com/docs/) · [Strava API Policy](https://www.strava.com/legal/api_policy) · [Open-Meteo historical weather forecasts](https://open-meteo.com/en/docs/historical-forecast-api) · [Open-Meteo forecasts](https://open-meteo.com/en/docs)

### Encircle season enrollment

The shared Worker also serves Encircle at [encircle.nabudahab.com](https://encircle.nabudahab.com/), with an isolated `/encircle/connect` connection page and `/encircle/auth/callback` when configured with the organizer's `ENCIRCLE_IMPORT_KEY` secret. This uses the existing Strava authorization callback domain; it does not change the desktop callback or the `/pages` callback. Apply `0002_encircle.sql` to the existing shared D1 database before enabling this route. Consent is separate and expires after 30 days. The organizer's private importer can read eligible outdoor activity GPS data from the August 1–December 5, 2026 Indiana season only; it never receives refresh tokens. Existing Graltitude browser sessions retain their IDs when the same athlete enrolls.
