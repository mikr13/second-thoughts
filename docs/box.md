# Box on a private Sprite

Use a dedicated synthetic Box account and grant access only to the project Sprite. Fly's [Box connector guide](https://fly.io/sprites/ecosystem/) specifies an account-wide read/write grant. The app restricts its own behavior to reads of one configured folder. Other code on a trusted Sprite can still use the broader grant.

## Configure the demo

First run `node --test test/box.test.ts` locally. These tests mock all HTTP requests. The steps below use real services and are only for an authorized demo setup.

1. Inspect the matching connection with [Fly connector discovery](https://docs.fly.io/flyctl/cmd/fly_sprites_connectors). Use the Box connection's `gateway_base_url` as `BOX_GATEWAY` inside the Sprite. Keep it out of the browser and the repository. Fly injects credentials, so there is no Box token to set. [Sprites 2 uses the internal gateway](https://docs.fly.io/sprites/sprites-2/troubleshooting).
2. To use an existing dedicated folder, set `BOX_FOLDER_ID` to its numeric ID and skip the seeder. Never use account root. To stage a fresh demo run `node scripts/seed.ts --create-demo --initial-only` **inside the Sprite** from the project directory. This creates a uniquely named folder and uploads three receipts and two policies. Record the returned folder ID as `BOX_FOLDER_ID`.
3. Start the private service with both settings. Use `BOX_DEMO_DATE=2026-12-31` only for the fictional scenario. Scan in Box mode and confirm the $129 result and missing delivery evidence.
4. Run `node scripts/seed.ts --add-proof "$BOX_FOLDER_ID"` from the same directory, then scan again. The command checks the local seed record in `.data/` and verifies the folder's name and ID. It creates a single new file. Expect $369 including $240 due that day.
5. To create a new six-file folder in one operation, use `--create-demo` alone instead of steps 2 and 4. Each new invocation creates a different folder. On a failed write inspect the new folder before taking any further action. The script never overwrites, deletes or shares files. Retire test folders manually in Box when finished.

## Adapter contract

- [List items](https://developer.box.com/reference/get-folders-id-items) with [marker pagination](https://developer.box.com/guides/api-calls/pagination/marker-based). Ignore subfolders and web links. Require unique direct text filenames, stable numeric file and version IDs, and byte counts. Allow up to 25 files, 64 KiB each, and 10 pages. Unknown file types stop the scan.
- [Download](https://developer.box.com/reference/get-files-id-content) a specific version of each item with up to three concurrent reads. Reject partial content, invalid UTF-8, byte mismatches, and unexpected redirects. Permit a single documented [Box content redirect](https://developer.box.com/guides/downloads/file). Never store or log the signed URL.
- List again to compare all IDs, versions, filenames and sizes. Retry a changing inventory once within the original 45-second scan deadline. Any incomplete result raises a sanitized error and leaves the last verified snapshot in place.
- Only the separate seeder can [create folders](https://developer.box.com/reference/post-folders) or [upload files](https://developer.box.com/reference/post-files-content). The Fly-specific multipart upload route is `upload/files/content`. Send `attributes` first, then `file`. Use the connector's API Usage examples to verify route availability on your Sprite.

## Reproduce the private service

Use the current [Fly Sprites quickstart](https://docs.fly.io/sprites/quickstart) and [connector discovery](https://docs.fly.io/sprites/sprites-2/connectors). These commands assume a new dedicated private Sprite in your organization. Registering a named service replaces any previous definition for that name. Skip seeding when reusing an existing folder.

```sh
# On the build machine
npm run verify && npm run bundle
fly sprites file push -o "$ORG" -s "$SPRITE" .data/release.tar.gz /tmp/second-thoughts.tar.gz
fly sprites console -o "$ORG" -s "$SPRITE"

# Inside the Sprite
mkdir -p /home/sprite/second-thoughts/.data
cd /home/sprite/second-thoughts
tar -xzf /tmp/second-thoughts.tar.gz
node --test test/*.test.ts
export BOX_GATEWAY=$(sprite-env connectors find box | jq -er .connector.gateway_base_url)
# Fresh demos only. Never overwrite a prior demo record.
test ! -e .data/demo.json && node scripts/seed.ts --create-demo --initial-only > .data/demo.json
exit

# Back on the build machine
fly sprites services register -o "$ORG" -s "$SPRITE" http --port 8080 \
  --cwd /home/sprite/second-thoughts --env PORT=8080 --env HOST=0.0.0.0 \
  --env BOX_DEMO_DATE=2026-12-31 -- sh -lc 'set -eu
  cd /home/sprite/second-thoughts
  export BOX_GATEWAY=$(sprite-env connectors find box | jq -er .connector.gateway_base_url)
  export BOX_FOLDER_ID=$(jq -er .folderId .data/demo.json)
  exec node src/http.ts'
fly sprites config -o "$ORG" "$SPRITE"
```

Verify URL auth remains set to sprite and access to admins. For the two-stage demo, run the following inside that same project directory on the Sprite. Stop if any command fails and inspect the last successful step.

```sh
node scripts/smoke.ts initial
export BOX_GATEWAY=$(sprite-env connectors find box | jq -er .connector.gateway_base_url)
node scripts/seed.ts --add-proof "$(jq -er .folderId .data/demo.json)"
node scripts/smoke.ts complete
```

After restarting the service, `node scripts/smoke.ts restart` reads the prior snapshot without scanning again. Use this within 15 minutes. The smoke checks assume the exact fixture folder, never a real account folder. For browser checks on a private Sprite, forward with `fly sprites proxy -o "$ORG" -s "$SPRITE" 3197:8080`, run `REVIEW_URL=http://127.0.0.1:3197 npm run e2e -- --grep 1360` locally, then close the proxy to allow idle suspension. The browser tests change the two synthetic workspaces and read the dedicated live folder. They never write to Box or read personal purchases.
