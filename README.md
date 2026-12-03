# Urban Traffic, Transit & Emergency Route Optimization Platform

A simulation-based urban transportation engineering and decision-support web platform built with **React**, **TypeScript**, **Vite**, **Tailwind CSS**, **Leaflet**, and **Firebase** (Authentication + Cloud Firestore).

> **Data Provenance:** Road network topology and hospital POIs can be loaded from OpenStreetMap (Overpass API) with local IndexedDB caching or an offline sample city grid. All traffic volumes, congestion curves, ML training series, bus delays, and emergency dispatches operate on **deterministic simulated / BPR-modeled data** (no live municipal traffic feeds are connected).

---

## Core Modules & Pages

| Module | Routes / Tabs | Capabilities |
|---|---|---|
| **AI-Based Traffic Management** | `#/map`, `#/prediction`, `#/compare` | Interactive Leaflet traffic map with manual road incident placement, in-browser Random Forest congestion forecasting (chronological train/test split vs. Historical Mean & Last Observed baselines), and shortest-distance vs. traffic-aware vs. prediction-driven route comparison (`A*` & `Dijkstra`). |
| **Smart Public Transport Optimization** | `#/transit`, `#/operator` | Bus corridor timetable & delay evaluation under simulated congestion, headway vs. fleet sufficiency checks, and role-gated bus operator route modification proposals. |
| **Emergency Route Optimization** | `#/ambulance`, `#/history` | Severity-weighted hospital route recommendations (`critical`, `urgent`, `routine` queue-bypass assumptions), simulated dispatch playback, and immutable Firestore trip history logging. |
| **Evaluation & Governance** | `#/scenarios`, `#/evaluation`, `#/verification`, `#/reports`, `#/demo`, `#/limitations`, `#/tests`, `#/data-sources`, `#/architecture`, `#/account`, `#/admin` | Before/after incident impact scenarios, 150-trip paired routing & partial-information regret evaluation, deterministic self-tests, RBAC role-request approvals, and immutable admin audit logs. |

---

## Tech Stack

- **Frontend:** React 19, TypeScript, Vite 8, Tailwind CSS v4, Lucide Icons, Recharts, Chart.js
- **Mapping:** Leaflet (`leaflet`), React Google Maps (`@vis.gl/react-google-maps` optional), OpenStreetMap Overpass API + IndexedDB cache
- **Backend / Auth / DB:** Firebase Authentication (Google Sign-In) & Cloud Firestore with strict server-enforced RBAC rules ([firestore.rules](firestore.rules), [security_spec.md](security_spec.md))

---

## Run Locally

### Prerequisites
- **Node.js** (v20+ recommended) and **npm**

### Setup & Start
```bash
# 1. Install dependencies
npm install

# 2. Optional: configure environment variables
cp .env.example .env.local

# 3. Start development server (http://localhost:3000)
npm run dev
```

### Scripts
- `npm run dev` — Start Vite development server on port `3000`
- `npm run lint` — Run TypeScript type check (`tsc --noEmit`)
- `npm run build` — Build production static bundle into `dist/`
- `npm run preview` — Preview the production build locally

---

## Environment Variables

See [.env.example](.env.example):

| Variable | Required | Description |
|---|---|---|
| `GEMINI_API_KEY` | Optional | Gemini API key (used if server-side AI features are enabled). |
| `APP_URL` | Optional | Public URL of the deployed application. |
| `VITE_GOOGLE_MAPS_API_KEY` | Optional | Google Maps Platform API key for Google Maps views / Places Autocomplete (Leaflet + OpenStreetMap works without it). |

Firebase client configuration is stored in [firebase-applet-config.json](firebase-applet-config.json).

---

## Deployment

This project builds to a static SPA bundle in `dist/` (`npm run build`) and can be deployed immediately to **Vercel**, **Firebase Hosting**, or **Netlify**.

### Option 1: Deploy to Vercel (Fastest via GitHub)
1. Go to [vercel.com/new](https://vercel.com/new) and import `charankumarReddyB/Traffic-Platform`.
2. Vercel automatically detects **Vite** (`Build Command: npm run build`, `Output Directory: dist`). SPA routing is pre-configured in [vercel.json](vercel.json).
3. Add optional environment variables (`VITE_GOOGLE_MAPS_API_KEY`, etc.) if needed and click **Deploy**.
4. **Important for Firebase Auth:** In **Firebase Console → Authentication → Settings → Authorized domains**, add your deployed `*.vercel.app` domain so Google Sign-In works.

### Option 2: Deploy to Firebase Hosting (Recommended with Firestore)
[firebase.json](firebase.json) and [.firebaserc](.firebaserc) are pre-configured for project `gen-lang-client-0095094321`:

```bash
# 1. Build production bundle
npm run build

# 2. Sign in to Firebase CLI
npx firebase-tools login

# 3. Deploy Hosting (and Firestore security rules)
npx firebase-tools deploy --only hosting,firestore:rules
```

### Option 3: Deploy to Netlify
1. Connect `charankumarReddyB/Traffic-Platform` in Netlify.
2. Set **Build command:** `npm run build` and **Publish directory:** `dist`.
3. Add your Netlify domain to **Firebase Console → Authentication → Settings → Authorized domains**.

---

## Role-Based Access Control (RBAC)

- New sign-ins automatically receive role `user` (`active`).
- Users can request `bus_operator` or `ambulance` access from the **Account** tab (`#/account`).
- Admin accounts must be promoted in Cloud Firestore (`/users/{uid}` → `role: "admin"`); admins cannot self-promote through the client UI.
- See [security_spec.md](security_spec.md) and [firestore.rules](firestore.rules) for full collection invariants.
