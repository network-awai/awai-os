Design a review prototype for Awai OS Meiji, the Android-based Awai operating
system. The screen is Awai Home, the launcher, showing the first idle state of
Manimani, the default conversational bot of Itonami. The two example viewports
are a 390 × 844 phone and a 1440 × 900 desktop, in one responsive HTML page.

Use Japanese interface copy. Identify Manimani and make the next action obvious.
Show a short editable text composer, a labeled voice action and a secondary
route to the classic home with the accessible name 「アプリ一覧」. The phone
also reaches classic home by swiping. On desktop, controls have visible keyboard
focus and a logical tab order. Keep the conversation region empty of fabricated
history. Include a review-only variant for an unavailable local model with
「端末内モデルを準備してください」 and a way to open model setup. Do not
imply cloud fallback, a connected account or live microphone permission.

Aim for a quiet surface, generous spacing, clear hierarchy and no promotional
copy. Use Noto Sans JP or the platform sans-serif fallback, 16px body text,
48px minimum targets and 4.5:1 contrast for normal text. Allow Japanese copy
to wrap at 200% text size. Use a neutral surface, an ink-like foreground and
Awai blue (#1e50a2) for principal emphasis. Use dark mode if it can be achieved
with semantic CSS variables without reducing contrast. Respect reduced motion.

Keep the prototype self-contained with HTML and CSS. Use text, simple CSS
shapes and whitespace. Skip stock photos, illustrations, remote fonts,
JavaScript, real account data and requests to external services.
