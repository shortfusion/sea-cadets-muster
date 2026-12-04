# Card identity and the bzqr.us router

| | |
|---|---|
| **Status** | DRAFT 0.1 for discussion. Nothing here is final; the demo in this repo predates it. |
| **Date** | 2026-12-04 |
| **Scope** | What goes on the cadet ID card sticker (QR + NFC), how a scanned card is routed, the lost-card flow, and how multiple units share the scheme without sharing data |

## 1. Summary

Each cadet ID card gets a sticker that covers the existing seacadets.org QR code and holds an NFC tag in place. Both the QR code and the tag carry the same short URL:

```
HTTPS://BZQR.US/C/<UNIT>/<TOKEN>
```

- `<UNIT>` names the cadet's home unit; `<TOKEN>` is a random correlation ID, **not** the cadet's official NSCC identifier.
- Anyone who scans a lost card lands on a generic **lost-card page** with return instructions. Nothing about the cadet is shown.
- A unit's muster app resolves the token to a cadet using **that unit's own** roster. The router never sees the mapping.
- `bzqr.us` is a **directory, not a data hub**: it maps unit codes to unit-level public information and holds no cadet data. That keeps it cheap to run, low-risk, and easy to hand to NSCC HQ (or anyone else) later.

The name: **BZ** is "Bravo Zulu", the Navy's "well done"; **QR** is what's printed on the card.

## 2. Goals and non-goals

**Goals**

1. A scanned card never reveals more than the card itself already shows; in practice, less.
2. Cards can be revoked and reissued without changing a cadet's official identifier.
3. Multiple units can adopt the scheme independently, with no identifier collisions and no shared cadet data.
4. A lost card can be reported back to its unit.
5. Printed cards keep working for years, across app rewrites and a possible handoff to NSCC HQ.
6. The scheme is a short public spec that others can implement, not just this codebase.

**Non-goals**

- Replacing NSCC's official systems of record. Units keep only what muster needs.
- Authentication or access control. A card (or its NFC tag) is an identifier, not a credential; tags can be copied.
- Showing cadet information to the public, ever.

## 3. Background

Current cadet ID cards show name, photo, cadet ID, membership expiration date and assigned unit, plus a QR code on the back that links to seacadets.org. The plan is a printed sticker over that QR code which also secures an NTAG215 NFC tag. Because the official ID is already printed on the card, the original concern was only "expose nothing new". Moving to a correlation ID goes further: the sticker carries no official identifier at all, and a lost card can be revoked.

## 4. Design principles

1. **No new exposure.** Public endpoints never return anything derived from a specific card.
2. **The router holds no personal data.** Unit-level public information only.
3. **Correlation, not identity.** Tokens are random, unit-scoped, revocable and never reused.
4. **Printed URLs are permanent.** The domain, path shape and parsing rules are a long-term contract; changes are additive and versioned.
5. **Units own their data.** Each unit's roster, token mapping and logs live in that unit's backend.
6. **Spec over implementation.** The URL format, directory schema and unit endpoint contract are documented here so other implementations can exist.

## 5. The card identifier

### 5.1 Format

```
HTTPS://BZQR.US/C/<UNIT>/<TOKEN>[<CHECK>]
```

| Part | Rule | Example |
|---|---|---|
| Scheme + host | `https://bzqr.us`. Printed in uppercase; DNS and scheme are case-insensitive. | `HTTPS://BZQR.US` |
| Version prefix | `/C/` = card format v1. A future format uses a new prefix (`/C2/`); old prefixes keep working forever. | `/C/` |
| `UNIT` | 2 to 8 characters, `A-Z 0-9`, assigned in the unit directory (section 7.1). | `R61SCD` |
| `TOKEN` | 8 characters of Crockford base32 (`0-9 A-Z` minus `I L O U`), randomly generated, about 40 bits. | `7KQ9M4XP` |
| `CHECK` (optional) | One check character from the same 32-character alphabet, computed with the Luhn mod N algorithm (N = 32), so mistyped or misread tokens are rejected before any lookup. Crockford's own mod-37 check is avoided because it can produce `~` or `=`, which QR alphanumeric mode cannot encode. | `Z` (illustrative) |

**Parsing** is case-insensitive. Crockford rules apply on input: `O` reads as `0`, `I` and `L` read as `1`, and hyphens are ignored. That way a token copied by hand still resolves.

### 5.2 Why uppercase

QR codes have a compact alphanumeric mode covering `0-9 A-Z`, space and `$ % * + - . / :`. An all-uppercase URL fits it, a lowercase one does not. Measured at error-correction level M:

| URL | Length | QR size |
|---|---|---|
| `HTTPS://BZQR.US/C/R61SCD/7KQ9M4XP` | 33 | version 2 (25×25) |
| `HTTPS://BZQR.US/C/ABCDEFGH/7KQ9M4XPZ` (longest unit + check) | 36 | version 2 (25×25) |
| `https://bzqr.us/c/r61scd/7kq9m4xp` (lowercase) | 33 | version 3 (29×29) |

Fewer, larger modules print and scan more reliably on a sticker small enough to cover the existing code.

### 5.3 NFC tag contents

The tag carries the same URL as a single NDEF URI record, using the standard `https://` prefix code. With a native app later, a misdirected tap opens the app through App Links / Universal Links (section 7.4) instead of a browser chooser. Tags are locked after a verified write in production.

### 5.4 Collision avoidance, in layers

1. **Unit namespace.** Unit codes are unique within the directory, enforced in review.
2. **Per-unit uniqueness.** The issuing unit checks a new token against its own token list before writing it.
3. **Global improbability.** 40 random bits make collisions between units practically impossible even without layers 1 and 2.
4. **Versioning.** The `/C/` prefix leaves room to change any of this later without breaking printed cards.
5. **No reuse.** Revoked and expired tokens are retired permanently.

## 6. Token lifecycle

```
            issue + verify write
   (none) ──────────────────────▶ ACTIVE ──── membership lapses ───▶ EXPIRED
                                    │  ▲
                 reported lost /    │  │ found and returned
                 found-card report  ▼  │
                                  LOST ─────── not recovered ─────▶ REVOKED
                                    │
     transfer to another unit ──────┴──────────────────────────────▶ REVOKED (new card issued by new unit)
```

- **Issue:** the unit generates a token, the Program flow writes and verifies the tag, and the sticker QR is printed from the same token. Both are recorded in the unit's Tags record (token, tag UID, cadet).
- **Expire:** tokens can carry the membership expiration date already printed on the card.
- **Revoke:** the unit marks the token revoked; muster scans of a revoked token show "revoked card: see the Admin officer".
- **Transfer:** the old unit revokes; the new unit issues a new sticker. The router does **not** forward tokens between units, because forwarding would require it to hold per-token data.
- **Visiting cadets:** a scan of another unit's card is recognized by its unit code and can be logged as a guest from that unit, with no lookup into the other unit's data.

## 7. Architecture

```
  Finder's phone                     MAA phone (muster app)
       │                                  │
       │ GET /C/UNIT/TOKEN                │ (1) GET /units/UNIT.json   (cached)
       ▼                                  ▼
 ┌──────────────────────────────────────────────┐
 │                  bzqr.us                     │   no cadet data
 │  unit directory · lost-card page · app links │
 └──────────────────────────────────────────────┘
       │ found report (token, time)       │
       ▼                                  │ (2) roster + token map, events
 ┌──────────────────────┐                 ▼
 │  Unit backend (A)    │◀────────────────┘
 │  roster, tokens,     │      Unit backend (B), (C) ... same contract
 │  muster log, reports │
 └──────────────────────┘
```

### 7.1 Unit directory

One public JSON document per unit, plus an index. Adding or changing a unit is a pull request to the router repo, reviewed by maintainers.

```json
{
  "schema": 1,
  "code": "R61SCD",
  "name": "Example Division, U.S. Naval Sea Cadet Corps",
  "region": "6-1",
  "status": "active",
  "lostCard": {
    "message": "This card belongs to a cadet of Example Division. Please help us return it.",
    "email": "lostcard@example-unit.org",
    "phone": null,
    "mailing": "Example Division, PO Box 0000, City, ST 00000"
  },
  "backend": {
    "type": "apps-script",
    "foundReportUrl": "https://script.google.com/macros/s/.../exec",
    "contract": 1
  },
  "card": { "prefixes": ["C"], "checkChar": true }
}
```

Only unit-level, publishable contact information goes here: a unit mailbox, never a person's home address or phone.

### 7.2 Lost-card page

`GET /C/<UNIT>/<TOKEN>`

- Shows the unit's name and return instructions from the directory, and seacadets.org links.
- **Looks identical for valid, revoked and made-up tokens.** It must not reveal whether a token exists. An unknown unit code shows generic national contact information.
- An **"I found this card"** button sends `{unit, token, time, optional finder message/contact}` to the unit's `foundReportUrl`. Passive page views may also be reported, flagged as views, but only the button press is a meaningful signal.
- Finder privacy: no IP addresses or device fingerprints beyond short-lived rate limiting; optional contact details only if the finder types them.

### 7.3 Unit backend contract (v1)

Any backend that implements these can join; the current Google Apps Script is the reference.

| Operation | Caller | Notes |
|---|---|---|
| `roster` | MAA app (token-authenticated) | Cadets with tokens, names, ranks, notes |
| `events` | MAA app (token-authenticated) | Check-in/out and tag-programming events, idempotent by event ID |
| `found` | Lost-card page (public, rate-limited) | Accepts `{token, time, kind: view|report, message?}`; always returns the same response; notifies the unit only for valid tokens |

### 7.4 App links

The router serves `/.well-known/assetlinks.json` (Android) and `/.well-known/apple-app-site-association` (iOS), scoped to the `/C/` path prefix, so a future native app opens directly when a card is tapped outside the app. Without the app installed, the same URL shows the lost-card page.

### 7.5 Hosting, in phases

1. **Static (now):** GitHub Pages with a custom domain. Directory JSON and the lost-card page are static files; the page reads the path in the browser and posts reports directly to the unit backend. Note: GitHub Pages serves unknown paths through `404.html` (with a 404 status), and `.well-known/` needs Jekyll disabled (`.nojekyll`).
2. **Edge (later):** a small serverless function (for example Cloudflare Workers) for proper 200 responses, uniform timing, rate limiting and relaying found reports so unit backend URLs need not be public.
3. **Handoff (optional):** NSCC HQ, or another steward, takes over hosting. The domain and spec stay the same.

## 8. Security and privacy

| Threat | Mitigation |
|---|---|
| Enumerating cards or cadets | Random 40-bit tokens; uniform lost-card responses; router holds no mapping |
| Domain lapses and is re-registered by someone else, who then receives scans of minors' cards | Organization registrant, multi-year auto-renew, registrar lock, renewal contacts on a shared mailbox; treat as the top risk |
| DNS or registrar account takeover | Hardware-key 2FA, registrar lock, DNSSEC, CAA records, at least two adult admins |
| Directory tampering (redirecting a unit's found reports) | Branch protection, required reviews, signed commits on the router repo |
| Spam or forged found reports | Rate limits; reports only notify for valid tokens; humans verify before acting |
| Copied or cloned NFC tags | Accepted: muster is attendance, not access control. Locking prevents rewriting, not copying |
| Cadet data in logs or the repo | Logs hold tokens, never names; no real data in any repo; synthetic seed data for development |
| Public WHOIS for `.us` | `.us` forbids WHOIS privacy, so the registrant's contact details are public. Register with an organization's details and a unit mailbox, never a volunteer's home address |

## 9. Domain and governance

- **`bzqr.us`** is short, meaningful to Sea Cadets, and keeps card URLs at QR version 2. `.us` requires a genuine U.S. connection (nexus) and an intended-use category; nonprofit use fits.
- **Registrant:** an organization that will outlive any individual volunteer (a unit, the region, or NSCC itself), with at least two adult administrators.
- **Renewal:** register for the maximum term, enable auto-renew, and put renewal reminders on a shared mailbox.
- **Stewardship:** the router repo, directory and domain are governed in the open, with changes by reviewed pull requests. If HQ adopts it, hosting moves and the domain stays (or permanently redirects).

## 10. Migration from the demo

The current demo writes `https://seacadets.org/?<ID>` using the cadet's ID. Moving to this design:

1. Add a `Token` column to the Roster (and Tags) sheet; the app resolves tokens to cadets locally.
2. Program flow: generate a token (or take one from a pre-printed sticker's QR), write the new URL, verify, record.
3. The app accepts both formats during transition; old demo tags keep working until they are rewritten.
4. Card URL settings (host, prefixes, the unit's own code) come from the unit directory instead of being hard-coded.
5. Stand up `bzqr.us` with the static lost-card page and one directory entry.

## 11. Open questions

1. Does NSCC have official unit identifiers that should be used as `UNIT` codes, or does the directory assign its own?
2. Who registers and pays for `bzqr.us`, and under which organization's details (given public WHOIS)?
3. Is a sticker over the national QR code acceptable to NSCC, and may the lost-card page use the Sea Cadets name and branding?
4. Should tokens be generated when stickers are printed (pre-printed stock) or at programming time?
5. Check character: worth the extra QR module density, or rely on QR's own error correction plus manual-entry validation?
6. How should found reports reach a unit: email, the unit's Sheet, or both? Who acts on them?
7. Retention: how long are muster logs, found reports and revoked tokens kept?
8. League Cadets: same card scheme?
9. At what point is HQ approached, and with what (this spec, a pilot report, both)?

## 12. Glossary

- **Token / correlation ID:** random, unit-scoped identifier on a card; meaningful only inside the issuing unit's backend.
- **Unit directory:** public list of units and their unit-level contact and backend details, hosted at bzqr.us.
- **Router:** the bzqr.us service: directory, lost-card page and app-link files. Holds no cadet data.
- **Unit backend:** a unit's own data store implementing the contract in section 7.3.
- **MAA:** Master at Arms, who runs check-in/check-out at drill.
