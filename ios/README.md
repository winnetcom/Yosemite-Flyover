# Yosemite Flyover — iOS

Minimal SwiftUI + WKWebView shell that loads the offline WebGL flyover from a bundled static site.

## Build the web bundle

From the repo root (requires Node.js):

```bash
npm ci
npm run build:ios-web
```

This writes `ios/YosemiteFlyover/WebBundle/` (`index.html`, JS/CSS assets, and `terrain/`).

## Open & run in Simulator

```bash
open ios/YosemiteFlyover.xcodeproj
```

Or from the CLI:

```bash
xcodebuild \
  -project ios/YosemiteFlyover.xcodeproj \
  -scheme YosemiteFlyover \
  -destination 'platform=iOS Simulator,name=iPhone 17' \
  -configuration Debug \
  CODE_SIGNING_ALLOWED=NO \
  build
```

The app serves the bundle via `app://yosemite/...` so absolute `/terrain/...` fetches work offline.
