# Authentication email templates

Paste each file into **Supabase → Authentication → Emails → Templates**, using the subject shown in its table. Set the subject exactly as listed, paste the whole HTML, then Save.

| Template in Supabase | File | Subject |
|---|---|---|
| Confirm sign up | `confirm-signup.html` | Confirm your TripMate email |
| Reset password | `reset-password.html` | Reset your TripMate password |
| Change email address | `change-email.html` | Confirm your new TripMate email address |
| Password changed (security notification) | `password-changed.html` | Your TripMate password was changed |
| Email address changed (security notification) | `email-changed.html` | Your TripMate email address was changed |

**Order matters.** The three action templates link to `/confirm-email` and `/reset-password` with a token hash. Those pages exist only in the version of the app deployed with this change, so paste these templates **after** the new deployment is live (not before). The old links keep working until then.

**Variables used:** `{{ .TokenHash }}` (the one-time token), `{{ .Email }}` and `{{ .NewEmail }}`. Do not remove them. `{{ .ConfirmationURL }}` is not used, which is why a link opened on a different device still works.

**Security notifications** are sent only when enabled: in the dashboard, turn on the notifications for password and email changes (look for "Secure password change" and "Secure email change").

**Change email:** TripMate does not yet have an in-app change-email screen, so that template is not triggered until one exists. It is prepared so it is ready.

Design: TripMate's green (#315A46) and warm background (#F5F4EF); no images, so the emails stay readable in Gmail with images blocked; one button with the full link beneath it. No support address or company details are included, because none has been provided.
