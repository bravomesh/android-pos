# Daisy's Baby Shop - offline point of sale for Android

A fully offline point of sale for an Android phone or tablet, built with React and Capacitor on a local SQLite database. It ships set up as Daisy's Baby Shop, with a sample baby shop to explore.

## Features

- **Works offline**: all data lives in a SQLite database on the device, and
  the till needs no internet to trade
- **Owner's phone (optional cloud sync)**: the shop phone sends a copy of the
  shop to your own Supabase project whenever it has internet, and a second
  phone shows it, view-only. See "Two phones" in [BUILDING.md](BUILDING.md)
- **Product photos**: take a picture in the product form and it shows on the
  sale screen; products without one keep their coloured tile
- **Register**: product grid, search, per-item and whole-basket discounts, tax, and quantities typed in for
  goods sold by weight or length (1.5 kg)
- **Sales history**: every sale by day, with its lines, customer and who
  rang it up; the owner can reverse a sale (a return or a mistake), which puts the
  goods back and takes any debt off the customer's account
- **Stock for any kind of shop**: units (pieces, kilograms, litres, ...), a
  low-stock warning level per product (prefilled at 5), and items that are
  billed but not stocked, such as alterations or a delivery fee
- **Stock movements are accounted for**: damage, spoilage, theft, shop use and
  physical stock takes are recorded with a reason, not edited away
- **Credit sales**: put a sale on a customer's account with part payment or
  none, see what each customer owes, and take payments against it
- **Supplier credit**: record deliveries taken on credit, see what is owed
  to each supplier, and record paying them
- **Sample shop**: a new install opens on a sample baby shop (products,
  suppliers, customers, credit and a week of sales); the owner clears it
  with **Backup → Start afresh** when the real shop begins
- **Reports**: dashboard, profit and loss, sales by product, sales trend,
  stock valuation, low stock
- **Daily backup and restore**: a PDF sales report and a full JSON data
  export, written automatically for each trading day; the JSON file restores
  the whole shop onto a new tablet
- **Owner and shopkeeper roles**: shopkeepers get the register, sales
  history and customers; the owner gets everything, including the
  dashboard, stock, restocking, expenses, backups and user accounts. Each
  sale records who rang it up
- **Runs on any Android 6+ device**, phone or tablet, with no special
  permissions

## Building the APK

See **[BUILDING.md](BUILDING.md)** for the full build, signing, install and
first-run checklist.

## Architecture

```
┌──────────────────── Android APK (Capacitor) ────────────────────┐
│  React screens (MUI)  ──►  api/ facade  ──►  database services  │
│                                                   │             │
│                                                   ▼             │
│                                       SQLite file on the device │
└───────────────────────────────────────────────────┬─────────────┘
                                                    │ optional sync
                                                    ▼
                                          your Supabase project ──► owner's phone (view only)
```

## Development

You need Node.js 18 or later. Building the APK also needs Android Studio and
JDK 21 (see [BUILDING.md](BUILDING.md)).

```bash
npm install
npm run dev          # the app in a browser at http://localhost:3000
npm test             # the test suite (vitest, against a real SQLite engine)
npm run dev:android  # the app on a phone over USB, with live reload
npm run apk          # Daisys-Baby-Shop.apk, ready to install
```

The browser build runs the same SQLite database through jeep-sqlite and
keeps it in IndexedDB, so every screen works there. The one difference is
that the daily backup files go into the browser's own storage, not a folder
you can open.

## Project Structure

```
src/
├── main.tsx                 # Entry point: providers, then DatabaseGate → App
├── api/                     # The facade every screen calls (index.js),
│                            # mapped onto the database services (localApi.js)
├── services/
│   ├── database/            # SQLite: schema and transactions
│   │                        # (DatabaseService.js), one service per area
│   ├── backup/              # Nightly PDF + JSON export, scheduler, restore
│   └── sync/                # Copy to Supabase for the owner's phone
├── components/              # Screens (register, sales, stock, users, ...)
├── reducers/, actions/      # Redux: signed-in user and the cart
└── money.ts                 # The shop's currency, used everywhere
```

## Database Schema

The app uses SQLite with the following tables:

| Table | Description |
|-------|-------------|
| users | User accounts and authentication |
| products | Product catalog |
| product_types | Product categories |
| stock | Inventory quantities |
| customers | Customer information |
| vendors | Supplier information |
| transaction_headers | Sales transactions |
| transaction_details | Sale line items |
| credit_transactions | Credit sale tracking |
| expenses | Expense records |
| expense_types | Expense categories |
| receivings | Inventory purchases |
| stock_adjustments | Damage, spoilage, theft, shop use and stock takes |
| daily_exports | Which days have been backed up |
| product_photos | One photo per product, kept out of the product list |

## Default login

- **Username**: `admin`
- **Password**: `admin`

Change it from the **Users** screen before the shop opens. The app shows a
warning banner until you do, and there is no override once it is changed:
if the new password is lost, the only way back in is to reinstall, which
erases the data.

## Configuration

- **Shop name** (menu, sign-in, daily report): `src/shop.ts`
- **Currency**: `src/money.ts`
- **App name under the icon**: `appName` in `capacitor.config.json` and
  `app_name` in `android/app/src/main/res/values/strings.xml`

Leave the package name `com.pos.mobilepos` as it is once a shop is trading.
Android treats a new package name as a different app, so the installed one
and its data would not be updated.

## Troubleshooting

### Database Not Initializing

1. Check console for errors
2. Ensure jeep-sqlite is properly loaded for web
3. On Android, check that the SQLite plugin is properly installed

### Build Errors

1. Clean the build: `rm -rf build && npm run build`
2. Sync Capacitor: `npx cap sync`
3. In Android Studio: **Build > Clean Project**

### App Crashes on Start

1. Check Android Studio Logcat for errors
2. Ensure minimum SDK version is 23+
3. Check that all Capacitor plugins are properly installed

## Not built yet

- Changing the shop from the owner's phone (it only views; one phone writes, so nothing can conflict)
- Receipt printing over Bluetooth
- Barcodes and shelf codes (the product form no longer asks for them; the
  database still has the columns)
- PIN login for shopkeepers

## License

MIT

## Support

For issues, check the main project documentation or open an issue in the repository.
