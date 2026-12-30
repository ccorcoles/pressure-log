# Pressure log

A web app for logging blood pressure at home. It installs on a phone or computer, works offline, and keeps readings on the device. If you sign in with Google, it also keeps them in a Google Sheet laid out for printing.

It is plain HTML, CSS and JavaScript, with no build step and no server of its own.

## Try it

```bash
npm start
```

Open <http://localhost:8000>. Everything except Google sign-in works straight away.

## Put it online

Upload this folder to any static host that serves HTTPS, such as GitHub Pages, Netlify or Cloudflare Pages. Phones only install web apps served over HTTPS.

## Turn on Google sign-in

This is done once, by whoever hosts the app.

1. Create a project at <https://console.cloud.google.com>.
2. Under **APIs & Services > Library**, enable the **Google Sheets API** and the **Google Drive API**.
3. Under **Google Auth Platform**, fill in the app name and contact address, and choose **External** users.
4. Under **Data access**, add the scope `https://www.googleapis.com/auth/drive.file`.
5. Under **Clients**, create an OAuth client of type **Web application**. Add every address the app runs at:

   | Field | For local testing | For the published app |
   |---|---|---|
   | Authorised JavaScript origins | `http://localhost:8000` | `https://ccorcoles.github.io` |
   | Authorised redirect URIs | `http://localhost:8000/` | `https://ccorcoles.github.io/pressure-log/` |

   The redirect URI must match exactly, including the final slash.
6. Paste the client ID into `config.js`. It is not a secret. Do not add the client *secret*; the app does not use it.
7. While the app is in **Testing**, only the test users you list can sign in. Under **Audience**, choose **Publish app** to open it to everyone.

## How it works

- Every change is stored on the device first, then sent to the sheet. Changes made offline are sent later.
- `drive.file` gives the app access only to files it creates, not to the rest of the person's Drive.
- Google's permission lasts one hour, and a web app without a server cannot extend it in the background. When you save after that, the page goes to Google and straight back.
- Signing in on a second device finds the same sheet and merges both logs. If a reading was edited on both, the latest edit wins.
- The **Readings** tab is redrawn by the app, so edit readings in the app and not in the sheet. A hidden tab, **App data**, holds the full log.
- **Print or save PDF** uses a Google export address with A4 settings already chosen. Google does not document that address. If it ever stops working, open the sheet and use **File > Print**.

## Files

| File | Purpose |
|---|---|
| `js/app.js` | Screens and interaction |
| `js/store.js` | Local storage and merging |
| `js/google.js` | Sign-in, Drive and Sheets calls, sync |
| `js/sheet.js` | Layout of the printed sheet |
| `sw.js` | Offline support |

`npm test` runs the tests (Node 22 or later, nothing to install).

The bundled font is Atkinson Hyperlegible Next, under the SIL Open Font License (`fonts/LICENSE`).
