# The /start message and its picture

`/start` answers with one of two templates, `bot.start.welcome` or `bot.start.welcome_back`. With a
picture stored and the switch on, the answer is ONE photo message: the picture, the same text as its
caption, and the main menu keyboard on it. «ربات ← پیام خوش‌آمد» edits both, previews them and sends a
test to the administrator who asks.

| Part    | Where it is kept                                                                |
| ------- | ------------------------------------------------------------------------------- |
| Picture | `tenant_media_assets`, slot `START_WELCOME`: PNG or JPEG, 1 MB. In every backup |
| Switch  | feature flag `start_welcome_image`, off by default                              |
| Texts   | the two templates, with their placeholders, formatting and history              |

A hosted bot is a shop of its own, so its picture, switch and texts are its own.

## When the text goes alone

- No picture, or the switch is off: exactly the message of before.
- The caption is over Telegram's 1,024 characters after the placeholders are filled. The page warns.
- Telegram definitely refused the photo. Then, and only then, the text follows.

When the outcome is unknown (a timeout, a lost answer) nothing more is sent: the customer may already
have the message, and a second one would be a duplicate. They can press /start again.

The file handle Telegram returns is reused for the next customers and kept in memory only. A new
picture is a new version and is uploaded again.
