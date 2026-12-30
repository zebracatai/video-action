# Zebracat AI Video Generator for GitHub Actions

Turn release notes, a changelog or any text into a short AI video from a GitHub workflow. The action sends your text to the [Zebracat](https://www.zebracat.ai/?utm_source=github&utm_medium=referral&utm_campaign=dev-listings) text to video API, which writes the script, picks the footage, adds a voice-over and captions, and renders an MP4. It plans and prices the video first, and spends money only when the price is within the limit you set.

- Free by default: `max-usd: 0` plans the video and puts its exact price in the run summary.
- With `max-usd` set, it makes the video when the price is at or under it and outputs the MP4 link.
- Vertical (9:16 for Shorts, Reels and TikTok), horizontal or square; voice-overs in many languages.
- Re-running a workflow reuses its plan, and a retried Generate never charges twice.

API reference: [docs.zebracat.ai](https://docs.zebracat.ai)

## Quick start

1. Create an API key at [studio.zebracat.ai/developers](https://studio.zebracat.ai/developers). API usage is paid from the API balance on that page.
2. In your repository, open **Settings > Secrets and variables > Actions** and add a secret named `ZEBRACAT_API_KEY` with the key.
3. Add a step:

```yaml
- id: video
  uses: zebracatai/video-action@v1
  with:
    api-key: ${{ secrets.ZEBRACAT_API_KEY }}
    text: ${{ github.event.release.body }}
    max-usd: "0" # plan and price only; raise it to make the video
```

The run summary shows the price and a link to the plan in the Zebracat editor, where you can read and change it. When the price looks right, set `max-usd` to that amount or more.

## Sign in

The action signs in with an API key only, the `api-key` input: a workflow run has nobody there to sign in in a browser. The key spends your API dollar balance, not your plan's credits. Keep it in a repository secret, never in the workflow file.

## Example: a video for every release

[`examples/release-to-video.yml`](examples/release-to-video.yml) runs when you publish a release, makes a 30 second video from the release notes and attaches the MP4 to the release. Copy it to `.github/workflows/release-video.yml`, add the `ZEBRACAT_API_KEY` secret, and set the repository variable `ZEBRACAT_MAX_USD` when you want it to spend.

```yaml
on:
  release:
    types: [published]

permissions:
  contents: write

jobs:
  video:
    runs-on: ubuntu-latest
    steps:
      - id: video
        uses: zebracatai/video-action@v1
        with:
          api-key: ${{ secrets.ZEBRACAT_API_KEY }}
          text: |
            A 30 second video announcing ${{ github.event.repository.name }} ${{ github.event.release.tag_name }}.
            ${{ github.event.release.body }}
          max-usd: ${{ vars.ZEBRACAT_MAX_USD || '0' }}
          aspect: horizontal

      - if: steps.video.outputs.status == 'generated'
        env:
          GH_TOKEN: ${{ github.token }}
          VIDEO_URL: ${{ steps.video.outputs.video-url }}
          TAG: ${{ github.event.release.tag_name }}
        run: |
          curl -sSfL -o "release-video-$TAG.mp4" "$VIDEO_URL"
          gh release upload "$TAG" "release-video-$TAG.mp4" --repo "$GITHUB_REPOSITORY" --clobber
```

## Inputs

| Input | Default | What it does |
|---|---|---|
| `api-key` | required | Your Zebracat API key. Pass it from a secret. |
| `text` | required | What the video is about. Up to 20,000 characters; longer text is cut with a warning. |
| `input-kind` | `idea` | `idea`: Zebracat writes the script from the text. `script`: the text is spoken word for word. `url`: the text is a link (a blog post, a product page) to make the video from. |
| `max-usd` | `0` | Spending limit in US dollars. `0` plans and prices only. |
| `seconds` | `30` | Target length, 1 to 600. |
| `aspect` | `vertical` | `vertical` (9:16), `horizontal` (16:9) or `square` (1:1). |
| `language` | empty | Spoken language by name, such as `english` or `german`. Empty: the language of the text. |
| `media-type` | empty | Kind of footage, such as `ai_video`, `stock` or `motion_graphics`. Empty: Zebracat picks one. |
| `wait` | `true` | `true`: wait for the MP4 and output its link. `false`: start the render and end the step. |
| `timeout-minutes` | `30` | How long to wait for the plan, and then for the video. |

## Outputs

| Output | When | Value |
|---|---|---|
| `status` | always | `quoted`, `generating`, `generated`, `not-generated` or `needs-input` (see below) |
| `task-id` | after planning | The Zebracat video id |
| `price-usd`, `credits` | after planning | The exact price of the planned video |
| `editor-url` | after planning | The plan in the Zebracat editor |
| `video-url` | `generated` | The finished MP4 |
| `error-type` | the step failed | See Errors |

What each `status` means:

- `quoted`: `max-usd` is 0. The plan and its price are ready; nothing was spent.
- `generated`: the video was made; `video-url` is the MP4.
- `generating`: `wait: false`; the render runs on in your Zebracat account.
- `not-generated`: the price was over `max-usd`, the dollar price was unknown, or the API balance was too low. The step passes with a warning and the plan stays in your account.
- `needs-input`: the plan has a question for you. Answer it in the editor (`editor-url`).

## Errors

The step fails, with one of these in `error-type`, when the video cannot be planned or made:

| `error-type` | What happened | What to do |
|---|---|---|
| `missing_key` | `api-key` is empty | Add the `ZEBRACAT_API_KEY` secret. Workflows started by a pull request from a fork get no secrets. |
| `authentication` | The API answered 401 `authentication_failed`: the key is wrong, revoked or expired | Check the secret, or create a new key at [studio.zebracat.ai/developers](https://studio.zebracat.ai/developers). [Error reference](https://api.zebracat.ai/docs/guides/errors#authentication_failed) |
| `invalid_input` | An input is out of range or empty | The log names the input and the values it takes |
| `insufficient_funds` | The balance ran out between the price check and Generate | Top up on the Developers page |
| `timeout` | The video was not ready within `timeout-minutes` | It keeps rendering; find it in your Zebracat account |
| `video_failed` | The render stopped | The log has the reason and the request id to send to support |
| other | Any other API error, by its type | The log has the message and the request id for support |

This repository's own CI runs the action with a key that does not exist and checks that it fails with `authentication`.

## Cost

Planning is free. A video's price depends on its plan (length, footage, models), so the action reads the exact quote before it spends. See [pricing](https://www.zebracat.ai/pricing?utm_source=github&utm_medium=referral&utm_campaign=dev-listings) and the [API docs](https://docs.zebracat.ai).

## Development

```sh
npm ci
npm run build   # bundles src/ into dist/index.mjs, which is what GitHub runs
npm test        # runs dist/index.mjs against a local stand-in API; no key, no charge
```

Commit `dist/` with your change; CI checks that it matches the source.

## More from Zebracat

- [zebracat-node](https://github.com/zebracatai/zebracat-node) and [zebracat-python](https://github.com/zebracatai/zebracat-python): API clients
- [zebracat-cli](https://github.com/zebracatai/zebracat-cli): make videos from your terminal
- [api-examples](https://github.com/zebracatai/api-examples): quickstarts and n8n workflows
- [faceless-channel-starter](https://github.com/zebracatai/faceless-channel-starter): a daily faceless video channel on Vercel

Questions: support@zebracat.ai

## License

MIT
