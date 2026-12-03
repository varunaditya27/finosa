<div align="center">

# FinOSA mobile

A React Native app that shows accounts, transactions and monthly totals from the FinOSA API in [apps/api](../api).

</div>

## What it shows

Four screens and two forms: Overview (monthly totals and spending by category), Accounts, History (with a category filter), Add transaction and Add account. The server works out every balance and total from the recorded transactions, so a figure can always be traced back to them. A failed save keeps what you typed and can be retried without recording twice. No bank is connected.

## Run it

1. Start the API and its database (see [apps/api](../api)), on a port the phone can reach.
2. In this folder, copy `.env.example` to `.env` and put your computer's Wi-Fi address in it, for example `http://192.168.1.20:3111`. The phone cannot use `localhost`. Restart the dev server after any change to `.env`.
3. `npm install`, then `npx expo start`.
4. On an Android phone, install Expo Go, then scan the QR code shown in the terminal. The web preview cannot reach the API, because the server does not allow browser requests from another address.

The phone and the computer must be on the same Wi-Fi network, with mobile data off on the phone. Expo Go also has to match the project's Expo SDK version exactly. This project uses SDK 58, the version the Play Store's Expo Go currently supports. If Expo Go reports that the project is incompatible, the two versions differ: update Expo Go, or install the build for this SDK from [expo.dev/go](https://expo.dev/go).

## Check it

- `npm test` runs the unit tests for money, dates, the API client and its converters, and the saved-message store.
- A real-server check lives in `src/api/end-to-end.test.ts`. It is skipped unless `E2E_API_URL` is set; the file header says how to run it against the test database.
- `npx tsc --noEmit` type-checks.
- `npx expo lint` lints.

## Decisions

Amounts are whole paise stored as `bigint`, and the only currency is INR, as the [domain model](../../docs/04-domain-model.md) requires. Colors, type and spacing live in `src/theme.ts`, copied from the brand tokens in [assets/brand](../../assets/brand). The app is locked to light mode because the brand has no dark theme.
