# Card identity

| | |
|---|---|
| **Status** | DRAFT 0.2 for discussion. Nothing here is final; the demo in this repo predates it. |
| **Date** | 2026-12-04 |
| **Scope** | What goes on the cadet ID card sticker (QR + NFC), how it is read, how cards are issued and revoked, and how multiple units share the scheme without sharing data |

**Changes in 0.2:** the card now carries a self-identifying correlation value instead of a URL. No domain or online service is involved in reading a card. Lost-card return becomes a printed line of text. The `bzqr.us` router approach moved to [Alternatives considered](#10-alternatives-considered), with its risk analysis corrected.

## 1. Summary

Each cadet ID card gets a sticker that covers the existing seacadets.org QR code and holds an NTAG215 NFC tag in place. The QR code and the tag carry the same short value:

```
BZ1:<UNIT>:<TOKEN>
```

- `BZ` marks it as one of our cards (**BZ**: "Bravo Zulu", the Navy's "well done"); `1` is the format version.
- `<UNIT>` is the cadet's home unit code; `<TOKEN>` is a random correlation ID, **not** the cadet's official NSCC identifier.
- The value means nothing on its own. Only a unit's muster app, holding that unit's roster, can turn it into a cadet.
- Reading a card involves **no domain, no web request and no shared service**. A card keeps working as long as its unit's roster does.
- A printed line on the sticker ("Found this card? Contact …") provides lost-card return without any online component.

## 2. Goals and non-goals

**Goals**

1. A scanned card never reveals more than the card itself already shows; in practice, less.
2. Cards can be revoked and reissued without changing a cadet's official identifier.
3. Multiple units can adopt the scheme independently, with no identifier collisions and no shared cadet data.
4. Printed cards have no external dependencies that can lapse, be hijacked or be shut down.
5. A lost card can be returned to its unit.
6. The scheme is a short public spec that others can implement, not just this codebase.

**Non-goals**

- Replacing NSCC's official systems of record. Units keep only what muster needs.
- Authentication or access control. A card (or its NFC tag) is an identifier, not a credential; tags and QR codes can be copied.
- Knowing when or where a lost card was found.

## 3. Background

Current cadet ID cards show name, photo, cadet ID, membership expiration date and assigned unit. The back carries a QR code that every card shares, linking to seacadets.org; there is no lost-card capability. The plan is a printed sticker over that QR code which also secures an NFC tag. Because the official ID is already printed on the card, the original bar was "expose nothing new". A random correlation value goes further: the sticker carries no official identifier, and a lost card can be revoked.

## 4. Design principles

1. **No new exposure.** Nothing on the sticker identifies a cadet outside the issuing unit's system.
2. **Offline by construction.** Reading a card never requires a network request; the muster app resolves values from its cached unit roster.
3. **Correlation, not identity.** Tokens are random, unit-scoped, revocable and never reused.
4. **Printed cards are permanent.** The value format and parsing rules are a long-term contract; changes are additive and versioned.
5. **Units own their data.** Each unit's roster, token mapping and logs live in that unit's backend.
6. **Shared registries never carry credentials.** Anything shared between units (such as the unit-code registry) is public, display-only information. Backend addresses and access tokens are configured locally on each device.
7. **Spec over implementation.** The value format, NFC record and unit backend contract are documented here so other implementations can exist.

## 5. The card value

### 5.1 Format

```
BZ1:<UNIT>:<TOKEN>[<CHECK>]
```

| Part | Rule | Example |
|---|---|---|
| Namespace + version | `BZ` followed by a format version digit. Version 1 is this spec. Readers ignore values with an unknown namespace and report unknown versions as "unsupported card format". | `BZ1` |
| Separator | `:` | |
| `UNIT` | 2 to 8 characters, `A-Z 0-9`, assigned in the unit registry (section 7.3). | `R61SCD` |
| `TOKEN` | 8 characters of Crockford base32 (`0-9 A-Z` minus `I L O U`), randomly generated, about 40 bits. | `7KQ9M4XP` |
| `CHECK` (optional) | One character from the same 32-character alphabet, computed over `UNIT` and `TOKEN` with the Luhn mod N algorithm (N = 32). Catches mistyped or misread values before any lookup. Crockford's own mod-37 check is avoided because it can produce `~` or `=`, which QR alphanumeric mode cannot encode. | `Z` (illustrative) |

**Parsing** is case-insensitive, and surrounding whitespace is ignored. Crockford rules apply on input: `O` reads as `0`, `I` and `L` read as `1`, and hyphens are ignored, so a value copied by hand still resolves. A reader also accepts the value wrapped in a URL path (see 10.2), so a future URL-based card would not need new tokens.

### 5.2 QR code

The value is printed in uppercase so it fits QR's compact alphanumeric mode (`0-9 A-Z`, space and `$ % * + - . / :`). Measured at error-correction level M:

| Value | Length | QR size |
|---|---|---|
| `BZ1:R61SCD:7KQ9M4XP` | 19 | version 1 (21×21), the smallest QR |
| `BZ1:R61SCD:7KQ9M4XPZ` (with check) | 20 | version 1 (21×21) |
| `BZ1:ABCDEFGH:7KQ9M4XPZ` (longest unit + check) | 22 | version 2 (25×25) |
| `HTTPS://BZQR.US/C/R61SCD/7KQ9M4XP` (0.1 draft, for comparison) | 33 | version 2 (25×25) |

Fewer, larger modules print and scan more reliably on a sticker small enough to cover the existing code. Unit codes of 6 characters or fewer keep every card at version 1.

### 5.3 NFC tag

- **Record:** a single NDEF record of MIME type `application/vnd.bzqr.card` whose payload is the ASCII value (e.g. `BZ1:R61SCD:7KQ9M4XPZ`). No other app claims this type, so a misdirected read never opens a browser or another app.
- **Native Android (later):** a second record, an Android Application Record (AAR) naming the app's package, makes Android open the muster app (or its Play Store page) when a card is tapped outside the app.
- **Locking:** tags are made read-only after a verified write in production.
- Web NFC can read and write MIME records, so the current web app can adopt this without going native.

### 5.4 Collision avoidance, in layers

1. **Namespace.** The `BZ` prefix separates our values from any other QR code or tag.
2. **Unit codes.** Unique within the registry, enforced in review.
3. **Per-unit uniqueness.** The issuing unit checks a new token against its own token list before printing or writing it.
4. **Global improbability.** 40 random bits make collisions between units practically impossible even without layers 2 and 3.
5. **Versioning.** The version digit leaves room to change any of this without breaking printed cards.
6. **No reuse.** Revoked and expired tokens are retired permanently.

## 6. Lost-card return

The sticker carries one printed line next to the QR code, for example:

> Found this card? Please contact `<unit mailbox>`

- Use a unit-level contact (a shared mailbox), never a volunteer's personal details.
- This restores return instructions with no URL, no server and nothing to compromise. Today's cards have no lost-card capability, so this is a gain.
- What is given up: any record that a lost card was found. That is an accepted trade; see 10.2 if it becomes a requirement.

## 7. Architecture

```
   MAA phone (muster app)
   ├── local config: unit code, backend address, access token   (never from a shared registry)
   ├── cached roster: token → cadet, notes                      (works offline)
   │
   │  scan QR / tap NFC → parse BZ1 value → resolve locally
   │
   ▼
 ┌──────────────────────┐        ┌──────────────────────┐
 │  Unit backend (A)    │        │  Unit backend (B) …  │   same contract, no shared data
 │  roster, tokens,     │        │                      │
 │  muster log, tags    │        │                      │
 └──────────────────────┘        └──────────────────────┘

 Unit registry (public file in the project repo): unit codes and display names only.
 Used when assigning codes and for labelling visiting cadets. Not consulted at scan time.
```

### 7.1 Reading a card

1. Parse the value. Not `BZ…`: "not a cadet card". Unknown version: "unsupported card format". Bad check character: "card misread, scan again".
2. **Home unit:** look up the token in the cached roster. Unknown token: "unknown card". Revoked or expired: "revoked card: see the Admin officer".
3. **Another unit:** record it as a guest from that unit, labelled with the unit's display name if known. Nothing is fetched from the other unit.

### 7.2 Unit backend contract (v1)

Any backend that implements these can be used; the current Google Apps Script is the reference.

| Operation | Caller | Notes |
|---|---|---|
| `roster` | MAA app (token-authenticated) | Cadets with tokens, token status, names, ranks, notes |
| `events` | MAA app (token-authenticated) | Check-in/out, guest and tag-programming events; idempotent by event ID |

There is no public endpoint.

### 7.3 Unit registry

A public file in the project repository listing unit codes and display names. Adding a unit is a reviewed pull request. Its only jobs are preventing code collisions and labelling visiting cadets; the muster app may bundle a copy. Per principle 6, it never holds backend addresses, contacts for individuals or credentials.

```yaml
- code: R61SCD
  name: Example Division, U.S. Naval Sea Cadet Corps
  region: "6-1"
  status: active
```

## 8. Token lifecycle

```
            issue + verified write
   (none) ──────────────────────▶ ACTIVE ──── membership lapses ───▶ EXPIRED
                                    │  ▲
           cadet reports card lost  │  │ card recovered
                                    ▼  │
                                  LOST ─────── not recovered ─────▶ REVOKED
                                    │
     transfer to another unit ──────┴──────────────────────────────▶ REVOKED (new card issued by new unit)
```

- **Issue:** the unit generates a token; the sticker QR is printed from it; the Program flow writes and verifies the NFC tag (it can read the value from the freshly applied sticker's QR). Token, tag UID and cadet are recorded in the unit's Tags record.
- **Expire:** tokens can carry the membership expiration date already printed on the card.
- **Revoke:** the unit marks the token revoked; scans show "revoked card".
- **Transfer:** the old unit revokes; the new unit issues a new sticker.
- **Visiting cadets:** recognized by unit code and logged as guests, with no lookup into the other unit's data.

## 9. Security and privacy

| Concern | Assessment and mitigation |
|---|---|
| Reading the sticker | Any camera shows the raw value (and may offer to search it). Harmless: the value is meaningless outside the issuing unit's roster. |
| Forging another cadet's check-in | Requires that cadet's token, which exists only on their card and in their unit's backend. Random tokens prevent guessing from a name or official ID. |
| Copied or cloned QR codes and tags | Accepted: muster is attendance, not access control. Locking prevents rewriting a tag, not copying it. |
| Misdirected NFC reads | The custom MIME type gives Android nothing to open; at worst a generic "New tag scanned" notice. With a native app, the AAR opens the muster app instead. |
| Domain or service compromise | Not applicable: cards reference no domain or online service. |
| Shared registry tampering | Limited to code assignment and display names; reviewed pull requests, branch protection. Cannot redirect data or credentials (principle 6). |
| Lost devices | The MAA phone caches the unit roster; protect it with a screen lock, and rotate the unit access token if a device is lost. |
| Cadet data in logs or the repo | Logs hold tokens, never names; no real data in any repo; synthetic seed data for development. |

## 10. Alternatives considered

### 10.1 Cadet's official ID (the current demo)

The demo writes `https://seacadets.org/?<ID>`. Rejected for production: the official ID cannot be revoked or reissued, a URL sends misdirected reads to a browser, and the domain is not ours.

### 10.2 URL through a shared router (draft 0.1)

`HTTPS://BZQR.US/C/<UNIT>/<TOKEN>`, served by a `bzqr.us` router with a lost-card page and found-card reports.

**What it would add:** a lost-card page that can report a found card to its unit, and on iPhone, opening a native app from the Camera app or a background NFC read through Universal Links. iOS only acts on URLs in those paths; inside the app, scanning works with either format.

**Corrected risk analysis.** Because the router would hold no cadet data and tokens only have meaning inside their unit, losing the domain would **not** be a data breach. It would still be a serious child-safety and reputation incident:

- **Inappropriate content or phishing** shown to anyone scanning a minor's Sea Cadet card, including cadets themselves.
- **Fake return instructions** that ask finders to mail cards (which show a minor's name, photo and unit) somewhere else, or to give their own contact details.
- **Scan telemetry:** every request carries unit, token, time and IP address. Repeated scans of the same card from the same address build a pseudonymous trail; misdirected reads at drill reveal when and roughly where a unit meets.
- **Credential redirection, if the app trusted the router.** If the muster app took its backend address from the router's directory, whoever controlled the domain could capture the unit's access token and use it to pull the roster. Principle 6 exists to rule this out in any design.

**Why not now:** it adds a permanent external dependency, and the risks above, for a found-card report that no one has today. The printed return line covers the basic need.

**Keeping the option open:** readers accept the same value wrapped in a URL path, so if lost-card reporting becomes a requirement, newly printed cards could use `HTTPS://BZQR.US/C/<UNIT>/<TOKEN>` with the same tokens and rosters. That would require organization-owned registration with long-term auto-renew. `.us` also forbids WHOIS privacy, so the registrant's contact details would be public.

### 10.3 NFC tag UID only (no data on the tag)

Rejected: the QR code cannot carry a tag's factory UID without printing after programming, UIDs can be copied or emulated, and a damaged tag would force a new identity instead of a rewrite.

## 11. Migration from the demo

1. Add `Token` and token-status columns to the Roster (and Tags) sheet; the app resolves tokens locally.
2. Program flow: read the value from the new sticker's QR (or generate one), write the MIME record, verify, record. Locking stays off for testing.
3. The app accepts both the demo URL format and `BZ1` values during transition; old demo tags keep working until rewritten.
4. Add a sticker sheet generator: tokens plus print-ready QR codes and the return line, sized to cover the existing code.
5. Create the unit registry file with the first unit.

## 12. Open questions

1. Does NSCC have official unit identifiers that should be used as `UNIT` codes, or does the registry assign its own?
2. Is a sticker over the national QR code acceptable to NSCC? Should the sticker also print `seacadets.org` as text to keep the national reference?
3. Wording and contact for the printed return line, given limited sticker space.
4. Tokens generated at sticker printing (pre-printed stock) or at programming time?
5. Check character: worth one more character, or rely on QR error correction plus manual-entry validation?
6. MIME type name: keep `application/vnd.bzqr.card` unregistered, or register it with IANA (free)?
7. Retention: how long are muster logs and revoked tokens kept?
8. League Cadets: same card scheme?
9. At what point is HQ approached, and with what (this spec, a pilot report, both)?

## 13. Glossary

- **Card value:** the `BZ1:<UNIT>:<TOKEN>` string printed as a QR code and written to the NFC tag.
- **Token / correlation ID:** random, unit-scoped identifier; meaningful only inside the issuing unit's backend.
- **Unit registry:** public list of unit codes and display names in the project repository.
- **Unit backend:** a unit's own data store implementing the contract in section 7.2.
- **AAR:** Android Application Record, an NFC record that tells Android which app to open.
- **MAA:** Master at Arms, who runs check-in/check-out at drill.
