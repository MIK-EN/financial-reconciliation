"""Plain-text letters without tracking and without any user-supplied text."""

SIGNATURE = "\n\nЕсли это были не вы, ничего делать не нужно.\nEnglish for Developers\n"


def render(kind: str, secret: str | None, *, public_base_url: str) -> tuple[str, str]:
    """Return the subject and body; `secret` is the code or the reset token."""
    if kind == "password_changed":
        return (
            "Пароль изменён",
            "Пароль вашего аккаунта изменён, все входы завершены.\n"
            f"Если это были не вы, восстановите доступ: {public_base_url}/account\n\n"
            "English for Developers\n",
        )
    if not secret:
        raise ValueError(f"{kind} needs a secret")
    if kind == "register_code":
        subject, text = "Код регистрации", f"Ваш код регистрации: {secret}\nОн действует 15 минут."
    elif kind == "add_email_code":
        subject, text = (
            "Код подтверждения почты",
            (f"Ваш код подтверждения почты: {secret}\nОн действует 15 минут."),
        )
    elif kind == "reset_link":
        # The token stays in the fragment: it never reaches server logs or Referer.
        subject, text = (
            "Сброс пароля",
            (
                "Чтобы задать новый пароль, откройте ссылку:\n"
                f"{public_base_url}/reset-password#{secret}\n"
                "Ссылка действует 30 минут и срабатывает один раз."
            ),
        )
    else:
        raise ValueError("Unknown letter kind")
    return subject, text + SIGNATURE
