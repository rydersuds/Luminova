# Massage Fenix website

A redesign of [massagecalgary.ca](https://massagecalgary.ca/) that keeps the original navy-and-gold palette and adds built-in online booking.

## Run it

Requires **Node 22.13+** (for the built-in `node:sqlite`). There are no packages to install.

```sh
ADMIN_PASSWORD=choose-a-strong-password npm start
# site:  http://localhost:3000
# admin: http://localhost:3000/admin/login  (or the "Staff login" link in the site footer)
```

| Environment variable | Purpose |
| --- | --- |
| `PORT` | Port to listen on (default `3000`). |
| `ADMIN_PASSWORD` | The staff password. Turns on the admin; it's disabled when this is unset. Can be set in a private `.env` file in the project folder (see `.env.example`); `.env` is in `.gitignore` and never committed. |
| `COOKIE_SECURE` | Set to `1` when the site is served over HTTPS (or use `TRUST_PROXY=1` behind an HTTPS proxy) so the login cookie is marked Secure. |
| `DATA_DIR` | Where the SQLite database is stored (default: `massagefenix-data` in the home folder, outside the site). Use a persistent disk in production. |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `NOTIFY_EMAIL` | Optional. Email each new booking (simpler: the admin's Emails tab); see "Booking emails" below. `SMTP_FROM` optionally sets the sender (default: `SMTP_USER`); `SITE_URL` adds an admin link. |
| `NOTIFY_WEBHOOK_URL` | Optional. Each new booking is POSTed here as JSON with a `text` summary. This works with Slack, or with Zapier or Make to forward bookings by email or SMS. |
| `TRUST_PROXY` | Set to `1` behind a reverse proxy so rate limiting uses the real client IP. |

## How booking works

- Every "Book" button opens a booking panel that slides in over the current page, so visitors never lose their place. "Book this" on a service card opens it with that service already selected. The panel closes with ×, Escape or a click outside it.
- Clients pick a service and session length, then a date and time, then enter their details. They get a confirmation number and an "Add to calendar" file.
- Available times come from the opening hours in `config.js`, minus existing bookings (with a 15-minute turnover buffer) and any blocked time. Two people can't book the same slot.
- Staff sign in at `/admin/login` (linked as "Staff login" in the site footer) with `ADMIN_PASSWORD`. Sign-in lasts 12 hours, and there's a Log out button. There is no lockout after wrong passwords. Scripts can also call the admin API with HTTP Basic auth.
- The admin page (`/admin`) uses the website's look (glass, light/dark switch) and has three tabs:
  - **Appointments:** upcoming bookings with totals; cancel with one click.
  - **Hours:** the weekly schedule (open/closed and times for each day) and booking rules (start-time interval, break between clients, minimum notice, how far ahead). Saving applies immediately to the booking form and the hours shown on the website, with no restart. "Reset to defaults" goes back to `config.js`.
  - **Time off:** one-tap "Take today off" / "Take tomorrow off", or block any date and time range.
- Prices come from the price list in `config.js`. A service can only be booked for the session lengths that have a price (for example, hot & cold stone is 60 or 90 minutes). Clients who tick "first visit" get the first-visit price set by `firstVisitOffer` in `config.js` ($80 for a 60-minute massage, any type except hot & cold stone); other lengths and hot & cold stone stay at the regular price. The "Book your first massage" button in Specials ticks first visit and picks 60 minutes. Each booking stores its price and total, and the admin page shows expected revenue.
- The pricing table and service cards on the site show the same prices. Clicking a price opens booking with that massage and length already selected.
- `config.js` holds the default hours and rules (used until hours are saved in the admin page). To change prices, services, buffer, notice period or how far ahead clients can book, edit `config.js`.

## Project layout

- `public/`: the website (`index.html`, `styles.css`, `script.js`, `booking.js`)
- `admin/index.html`: the bookings dashboard, served only after login
- `server.js`: static files plus the booking API, backed by `node:sqlite`
- `config.js`: studio hours, services and booking rules
- `test/`: API tests (`npm test`)
- `public/fonts/`: Lato and Playfair Display served locally (no Google Fonts requests)
- `scripts/build-preview.js`: `npm run preview` writes self-contained previews to `dist/`. They load nothing from the internet and work without JavaScript:
  - `preview-all.html`: one page with tabs for the website, the website in a phone frame, and the admin dashboard
  - `preview.html`: the website with a drawn map instead of Google Maps. With JavaScript, a small in-browser demo server (`scripts/demo-backend.js`) stands in for `server.js`, so demo bookings show up in the admin (Staff login in the footer), and hours and time off changed there apply to the booking form. Demo data is kept in the browser; the admin's Reset demo button clears it. Without JavaScript, a CSS-only version of booking and login still works.
  - `admin-preview.html`: the admin dashboard, sharing the same demo data

## Booking emails

Every new booking can be emailed to the studio. The server sends it through an ordinary email account over SMTP, with no extra services.

**Easiest: the admin's Emails tab.** Log in, open **Emails**, enter who should get the emails, pick the provider (Gmail, Outlook, Yahoo, iCloud or Other), and enter the sending account and its password, then click **Save & send test email**. It's saved in the database (so it needs the same persistent disk as bookings), takes effect at once without a restart, and the password is never shown again. Booking emails can't be turned off from the admin; saving new settings replaces the old ones.

**Saved settings can't get lost.** Every save also writes spare copies outside the website's files: `email-settings.json` in the data folder, and `.massagefenix-email.json` in the hosting account's home folder (and next to the site folder). These copies are readable by the hosting account only. If the database ever starts without email settings, the site puts them back from the newest spare copy and says so in the Emails tab. The Emails tab also shows when the settings were saved and where data is kept. It shows a red warning if data is kept inside the site folder.

**The most durable option: GoDaddy's app settings.** In cPanel → **Setup Node.js App** → your app → **Environment variables**, add `BREVO_API_KEY` (the `xkeysib-…` key) and `BREVO_SENDER` (the sender email verified in Brevo), then restart the app. These live in the hosting account, not in any file, so no update can touch them. They're used whenever nothing is saved in the Emails tab. Emails go to `bookingEmailsTo` in `config.js` (FelixEtin@gmail.com) unless `NOTIFY_EMAIL` says otherwise.

**If the host blocks email ports** (many free hosting plans do: the test says it couldn't connect on 465 or 587), choose **Brevo** in the Emails tab. Brevo is an email service with a free plan that sends over HTTPS with an API key, so blocked ports don't matter, and it also avoids Microsoft's switch-off of password sign-in. Verify the sender address in Brevo, create an API key (it starts with `xkeysib-`), and turn off Brevo's blocking of unknown IP addresses (cloud hosts' addresses change); the tab shows these steps.

**Or with environment variables** (used when nothing is saved in the Emails tab). Add these lines to `.env` (or the host's environment settings) and restart:

```
SMTP_HOST=smtp.gmail.com
SMTP_PORT=465
SMTP_USER=the.account@gmail.com
SMTP_PASS=the-app-password
NOTIFY_EMAIL=info@massagecalgary.ca
SITE_URL=https://massagecalgary.ca
```

- `SITE_URL` (optional) adds a "See all bookings" link to the admin in each email.
- `NOTIFY_EMAIL` is who gets the emails; separate several addresses with commas.
- Gmail: turn on 2-Step Verification for the account, then create an app password at myaccount.google.com/apppasswords and use it as `SMTP_PASS` (the normal password won't work). Outlook/Hotmail: `smtp-mail.outlook.com`, port `587`. A mailbox from your web host (such as info@massagecalgary.ca): use the "outgoing server (SMTP)" settings your host gives you, usually port `465`.
- Each email lists the client, phone, email, massage, date and time, price and notes. Replying to it writes to the client.
- The admin's Appointments tab also shows where emails go and has a **Send test email** button. If sending fails, it shows the mail server's reason; booking still works either way.
- The password is only sent over an encrypted connection (port 465, or 587 with STARTTLS).

## Google Tag Manager / Analytics

`config.js` sets two IDs. Both are only added to the public website, never to the staff pages.

- `googleAnalyticsId: 'G-JFY02K6WZ1'` loads Google Analytics 4 directly, so visits are counted with no setup inside Tag Manager. **Don't also add a Google tag for G-JFY02K6WZ1 in Tag Manager**, or every visit is counted twice.
- `googleTagId: 'GTM-PF22RTKB'` loads the Tag Manager container. Use it for other tags such as Google Ads or the Meta pixel.
- Each finished online booking is sent to Analytics as a `generate_lead` event. It holds `service`, `duration`, `value`, `currency` and `first_visit`. Names, phone numbers and emails are never sent. In GA, go to **Admin → Events** and mark `generate_lead` as a key event to see bookings as conversions.
- The `GOOGLE_TAG_ID` and `GA_MEASUREMENT_ID` settings in GoDaddy override `config.js`. Set one to an empty value, or use `''` in `config.js`, to turn that tag off.

## Deploying

Any host that runs a long-lived Node process and has a persistent disk will work, such as Render, Railway, Fly.io or a small VPS. Serve it over HTTPS so the staff password travels encrypted. The site needs Node running `npm start`: uploading the files to plain file hosting (cPanel file manager, GitHub Pages, Netlify drop and similar) shows the pages, but staff login and bookings can't work there, and the login page will say so.

### Bookings are kept safe across updates

Appointments, email settings, hours and time off live in one database. It's kept in a
`massagefenix-data` folder in the hosting account's home folder, **outside** the website's
folder, so updating the site (GitHub, re-uploading, replacing the folder) can't delete it.
Older versions kept it in the site's `data` folder; the first start of this version copies it
over automatically and leaves the old copy in place. The server's log says where it's stored.

A backup copy is made every day in `massagefenix-data/backups`. Every day's copy is kept for
90 days, and the copy from the 1st of each month is kept forever.
To restore one, stop the app, replace `massagefenix-data/bookings.db` with the backup
(renamed to `bookings.db`), and start the app again.

To store it somewhere else, set `DATA_DIR` to a folder outside the website folder.
Settings made in the host's control panel (like `ADMIN_PASSWORD`) are kept across updates;
a `.env` file inside the site folder is not if the folder gets replaced.
