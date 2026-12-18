# Changelog

## 0.1.7

- Agents attach files to their replies with a `slack-files` fence: the plugin
  uploads them into the Slack thread. The Slack app needs the new
  `files:write` scope.

## 0.1.6

- Add the `fallbackProvider` and `fallbackModel` settings. While pooled
  accounts of the main provider have no usage left (a window at 95% or
  refused), new coordinators and workers start on the fallback provider.
- Hand a coordinator or worker whose turn the provider refused for a usage
  limit to a new thread on the fallback provider, in the same workspace. Its
  Slack threads, waiting messages, tasks, workers and queued messages move to
  the new thread, and its automatic retry is dropped.

## 0.1.5

- Add the `ownPosts` channel setting: a top-level message that another system
  posts with the bot's token, such as an alert, starts a coordinator without a
  mention. Posts from `bb slack-threads post` still do not.
- Post nothing when a coordinator's final reply is exactly `NO_REPLY`.

## 0.1.4

- Download files and images from Slack messages and list their local paths
  in the coordinator prompt, including relevant thread history.
- Keep files attached to question and approval replies available to the
  coordinator or worker that asked.
- Limit downloads to 25 MB per file and 20 files per prompt. Report skipped
  or failed downloads beside the message.
- Reuse saved files and delete them when their coordinator thread is deleted.
- Request the Slack `files:read` scope.
