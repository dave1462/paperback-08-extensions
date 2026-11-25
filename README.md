# Paperback 0.8 extensions

Extensions for **Paperback 0.8** (the current App Store version). Built against
`@paperback/types` / `@paperback/toolchain` `0.8.0-alpha.47` — the version your
0.8.11 app expects. (These are a different generation from the 0.9 build; don't
mix them.)

## Status per source

| Source | State | Notes |
|---|---|---|
| **MangaKatana** | Ready to test | Full implementation, incl. a fix for the site serving page images as `octet-stream`. |
| **MangaGeko** (mgeko.cc) | Ready to test | Full implementation. Browse uses the site's JSON endpoint. |
| **Comizy** (comizy.io) | **Scaffold** | Compiles, but selectors are placeholders — see the TODOs in `src/Comizy/Comizy.ts`. Send me the page source and I'll finish it. |

comix.to isn't here — on iOS its Cloudflare Turnstile + scrambled images can't be
done without the native WebView harvesting the Android extension uses.

## Test locally (fastest)

On a computer on the same Wi-Fi as your iPhone, with Node 20+:

```bash
npm install
npm run serve
```

It prints a LAN URL like `http://192.168.x.x:8080`. In Paperback 0.8:
**Settings → Extensions → Edit → +** and paste that URL, add it as a source repo,
then install MangaKatana and MangaGeko. Keep the terminal open while testing.

## Publish permanently (GitHub Pages)

Push this folder to a GitHub repo and the included workflow
(`.github/workflows/deploy.yml`) bundles and deploys it to Pages on every push.
Then add your Pages URL (e.g. `https://<user>.github.io/<repo>/`) in Paperback as
a source repo. Private repos need GitHub Pro for Pages.

```bash
npm install
git init && git add -A && git commit -m "Paperback 0.8 extensions"
gh repo create paperback-08-extensions --private --source=. --push
# then: repo Settings -> Pages -> Source: GitHub Actions
```

## Editing a source

Each `src/<Name>/<Name>.ts` is one source class extending `Source`, with a
`<Name>Info` export. The methods you touch: `getHomePageSections`,
`getViewMoreItems`, `getSearchResults`, `getMangaDetails`, `getChapters`,
`getChapterDetails`. HTML is parsed with `this.cheerio.load(...)`; requests go
through `this.requestManager.schedule(App.createRequest({...}), 2)`. To adapt to a
site change, update the CSS selectors.
