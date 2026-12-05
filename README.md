# Muster: cadet check-in for Sea Cadet drills (proof of concept)

A single-page web app the Master at Arms runs on a phone. Cadets are checked in or out by **NFC tag**, **QR code**, or **manual entry**, and every scan is written to a Google Sheet.

![Check-in, QR scan and tag programming screens](docs/preview.png)

| File | What it is |
|---|---|
| `index.html` | The phone app: one self-contained file, no build step |
| `apps-script/Code.gs` | Google Apps Script backend bound to the Sheet (Roster, Log, Tags, Today) |
| `docs/design/card-identity.md` | DRAFT design for production card identifiers (`BZ1:<UNIT>:<TOKEN>` correlation values), issuing and revocation, and multi-unit use |

## Card format

The QR code and the NFC tag on each card carry the same value:

```
https://seacadets.org/?<ID>
```

`<ID>` is letters and digits only. The app pulls the ID out of that URL; anything else (another website's QR code, a bare ID on a tag) is rejected as "Not a cadet card". Manual entry takes the ID alone. IDs are matched case-insensitively and stored upper-case.

To change the format, edit `CARD_BASE` / `CARD_RE` at the top of the script in `index.html` and `CARD_RE` in `Code.gs`.

## Phone requirements

| Input | Works on |
|---|---|
| NFC tag (and Program) | Chrome on Android with NFC only |
| QR code | Any modern phone browser with a camera, including iPhone Safari |
| Manual | Anything |

All of them require the page to be opened from an **https://** address (or `http://localhost`). Opening `index.html` as a local file does not work for NFC or the camera.

On Android Chrome, QR decoding uses the browser's built-in barcode detector. Elsewhere (iPhone), the app loads the small open-source jsQR decoder from cdn.jsdelivr.net the first time the camera starts, so that first start needs a connection.

## 1. Set up the Google Sheet

1. Create a new Google Sheet, ideally under a unit-owned Google account rather than a personal one.
2. **Extensions > Apps Script**. Replace the default `Code.gs` contents with this repo's `apps-script/Code.gs`. Save.
3. **Project Settings** (gear icon): set the time zone to `America/New_York`. Also set the Sheet's time zone under **File > Settings**.
4. Select `setup` in the function dropdown and click **Run**. Approve the permissions prompt.
5. Open the **Execution log**; copy the line `Access token: ...`. (Run `showToken` any time to see it again.)
6. Fill in the **Roster** tab: `CadetID | Name | Rank | Notes`. Enter the ID only, not the URL. The column is plain text, so leading zeros are preserved. **Notes** is a message relayed to the MAA when that cadet checks in (see "Check-in messages" below).
7. **Deploy > New deployment**, type **Web app**:
   - Execute as: **Me**
   - Who has access: **Anyone**
   - Copy the URL ending in `/exec`.

When you change `Code.gs` later, use **Deploy > Manage deployments > Edit > New version** so the `/exec` URL stays the same.

## 2. Host the page

This repo is laid out for GitHub Pages: `index.html` is at the root.

1. In the repo, **Settings > Pages > Build and deployment**: Source **Deploy from a branch**, branch **main**, folder **/ (root)**. Save.
2. After a minute the app is live at `https://shortfusion.github.io/sea-cadets-muster/`.
3. Open that address on the phone.

Any other static HTTPS host works too. (Apps Script's own HTML hosting will not work: it serves pages inside an iframe, and Web NFC only runs in a top-level page.)

## 3. Configure the phone

Open the page, paste the `/exec` URL and token into **Setup**, give the device a name (e.g. `MAA phone 1`), tap **Save**. "Connected. N cadets on roster." confirms it.

To set up more phones, tap **Copy setup link** and send that link to the other MAA devices; opening it fills in the URL and token automatically. Treat that link like a password.

## 4. Program the NFC tags (Program)

Intended process: the cadet hands over their ID card, a QR sticker is printed for their ID, and that sticker holds the NFC tag to the back of the card. Each tag gets a standard NDEF URL record, `https://seacadets.org/?<ID>`, the same value as the QR code.

Tap **Program** and follow the five steps shown across the top:

1. **Scan:** point the camera at the card's QR sticker (or type the ID under the camera).
2. **Confirm:** the ID is shown large with the cadet's name from the Roster. Check it against the ID card, then tap **Confirm & write**. IDs not on the Roster are flagged in amber. (The first time, Chrome asks for NFC permission.)
3. **Write:** hold the card flat against the back of the phone. The write happens the moment the tag is detected.
4. **Verify:** lift the card away and tap it again. This separate test read must find the exact URL on the same tag (matching UID). A different tag, a blank tag or a wrong value fails, with **Write again** to retry.
5. **Lock:** makes the tag permanently read-only. **Switched off for testing.**

Then **Next card**. The camera ignores the sticker you just programmed until it leaves the frame, so it won't re-read the same card.

Every verified tag is recorded in the **Tags** sheet: `ProgrammedAt, ReceivedAt, CadetID, Name, TagUID, Value, Verified, Locked, ReplacedID, Device, EventID`. That gives you a register of which physical tag went to which cadet; `ReplacedID` shows when a reused test tag previously held someone else.

### Turning on locking for production

In `index.html`, change:

```js
const LOCK_TAGS = false;
```

to `true`. The "TEST MODE · NO LOCK" badge disappears, and after a successful verify the app locks the tag while it is still against the phone, then records `Locked = YES`. Locking cannot be undone: a locked tag can never be rewritten, so a mistyped ID means a new tag. Keep it `false` until the process is settled.

Side effect worth knowing: because the tag holds a URL, an Android phone that taps a card while this app is *not* open will offer to open `seacadets.org` in the browser, exactly as scanning the QR code with the camera app would.

## 5. Muster

**Action** (what a scan does):

| Action | Behavior |
|---|---|
| **Auto** | First scan of the day checks in; next scan checks out; and so on |
| **In** / **Out** | Every scan forces that action (useful at a fixed quarterdeck vs. dismissal) |
| **Program** | Guided tag programming (section 4); no check-in happens. Tapping a tag outside the flow shows what it holds |

**Input** (how a card is read): **NFC tag**, **QR code** (live camera; keeps scanning card after card), or **Manual**. The choice is remembered per phone.

- Green banner + rising tone = checked in. Blue + falling tone = checked out. Amber = not on the roster (still logged) or not a cadet card (not logged).
- A repeat scan of the same cadet within 20 seconds is ignored. With the camera, a QR code held in view counts once; it must leave the frame before it counts again.
- **Aboard** shows who is currently checked in.
- With no signal, scans queue on the phone (header shows "N queued") and sync automatically when the connection returns. Each scan carries a unique ID so retries never double-log.
- With several phones, the Sheet is the source of truth; if another phone already toggled a cadet, the banner corrects itself.
- The camera is released when you leave the QR input or the app goes to the background.

In the Sheet, **Muster > Refresh Today sheet** builds an Aboard/Ashore view for the current drill date.

### If Android shows "New tag scanned" or offers another browser

That means Chrome was not listening when the card was tapped, so Android handled the tag itself (and, because cards hold a `https://` link, offered your default browser).

- Open the app **in Chrome** (not Brave, Samsung Internet, etc.; only Chrome has Web NFC). A setup link opened from a text or email may open in your default browser instead; copy it into Chrome, or set Chrome as the default browser.
- Easiest: in Chrome, menu (⋮) > **Add to Home screen**. The icon always opens the app in Chrome.
- Keep the app on screen with the screen unlocked. After the first **Start NFC** permission, NFC starts automatically whenever the page loads; the green "● NFC active" button confirms it is listening.
- Optional (Android 16): Settings > Apps > Special app access > **Launch via NFC**, and turn it off for browsers you don't want offered.
- Still happening with the app open? Settings (gear) > **NFC diagnostics** shows whether Chrome received the tap.

### Check-in messages

Whatever is in a cadet's **Notes** cell on the Roster is shown to the MAA, in a "MESSAGE FOR CADET" box, every time that cadet checks in (and on a repeat scan while they are in), with an extra triple tone and vibration so it isn't missed. Examples: `Report to XO`, `Confirm cadet brought lunch money`. It is not shown on check-out.

- It shows at every check-in until you clear the cell, so delete it once delivered.
- Phones refresh the roster about every 5 minutes, but when online the Sheet also returns the current note with each check-in, so an edit made moments before arrival still appears.
- The note is displayed on the MAA's screen, often within sight of other cadets, and is cached on the phone. Keep it to logistics; nothing medical, disciplinary or otherwise private.

## Log columns

`ReceivedAt, ScannedAt, DrillDate, CadetID, Name, Action, Mode, Source (nfc/qr/manual), TagUID, Device, EventID`

`ScannedAt` is when the phone saw the card (correct even for queued scans); `ReceivedAt` is when the Sheet got it.

## Security and privacy notes

- The web app is deployed as "Anyone" so phones can reach it without Google sign-in. The token keeps random requests out, but anyone with the token can post scans. Fine for a proof of concept, not a real access control. Run `rotateToken` to issue a new one (then update every phone).
- The Sheet holds minors' names and USNSCC identifiers. Keep it in a unit-controlled account, share it only with the people who need it, and check NSCC guidance on handling cadet personal information before taking this beyond a pilot.
