# Ledger

A small PWA for tracking incoming payments in PHP, with the CHF equivalent shown.

- Monthly overview with a tick box when a payment is received
- One-off, weekly and monthly payments
- Calendar view, overdue highlighting and a Home Screen badge
- Month-end reminder for the iPhone Calendar
- Live PHP → CHF rate (ECB data via Frankfurter)
- Backup and restore

All ledger data is stored only on the device. Nothing is sent anywhere except the request for the exchange rate.

## Install on iPhone

Open https://dan-e-l.github.io/ledgerC/ in Safari, tap Share, then "Add to Home Screen".

## Releasing changes

Bump `VERSION` in `sw.js` with every change so installed apps pick up the new files.
