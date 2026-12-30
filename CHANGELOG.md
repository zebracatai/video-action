# Changelog

## 1.0.2

- README: a Sign in section that says why the action takes an API key only, and what the key spends. The action itself is unchanged.

## 1.0.1

- The `media-type` examples no longer name `ai_image_video`: the API does not take it with an API key.

## 1.0.0

- First release: plans a video from text, outputs its price, and makes it within `max-usd`.
- Outputs `status`, `task-id`, `price-usd`, `credits`, `editor-url`, `video-url` and, on failure, `error-type`.
- Example workflow: a video for every GitHub release.
