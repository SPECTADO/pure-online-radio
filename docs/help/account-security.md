# Account security: two-step login and passkeys

Protect your own login so that a stolen password alone does not open it, and know what to do when you lose your phone.

Open the page from the user menu: click your name in the top-right corner and choose **Account security**. Every user has it; no permission is needed.

![The Account security page with the authenticator app turned on, one passkey, ten recovery codes left and this browser trusted.](images/account-security.png)

## What you can set up

| Way | What it is | Works |
|---|---|---|
| **Authenticator app (OTP)** | An app on your phone shows a new 6-digit code every 30 seconds. | Everywhere |
| **Passkey** | Your fingerprint, face or device PIN, or a security key with a PIN. | Only on an HTTPS address with a host name, on the station's public address |

Adding either of them turns the second step on:

- **Username and password** then also ask for a code from the app, a passkey or a recovery code.
- **Sign in with a passkey** on the sign-in screen needs no username, password or code.

> **Note:** A passkey as your only way also turns the second step on. Signing in with the password then asks for the passkey or a recovery code.

![The second sign-in step: Code from the app, Trust this browser for 30 days, Sign in, Use a passkey and Use a recovery code instead.](images/login-second-step.png)

## Setting up an authenticator app

1. In **Authenticator app (OTP)**, click **Set up an authenticator app** and enter your password.
2. Scan the QR code with the app, or type the **Secret** into it by hand.
3. Enter the 6-digit code the app shows and click **Turn on**. Nothing changes before this step.
4. If this is your first way to confirm a login, save the recovery codes shown next (see [Recovery codes](#recovery-codes)).

The setup stays open for 10 minutes and takes at most 10 wrong codes; after that start again. **Replace** moves it to a new phone, **Turn off** removes it.

## Adding a passkey

1. In **Passkeys**, click **Add a passkey**.
2. Give it a name you will recognise, enter your password and click **Add passkey**.
3. Follow the browser's prompt.

You can have up to 20 passkeys, and **Rename** or **Remove** each one. When the page says passkeys cannot be used, it gives the reason: the panel is open over plain HTTP, by IP address, or on another address than the station's public one.

A passkey marked **Cannot be used** was made for an earlier address of the station. It can only be removed.

## Recovery codes

With your first app or passkey you get **10 recovery codes**. Each signs you in **once** instead of a code or a passkey.

- They are shown **only once**. Use **Copy** or **Download as text file** and keep them somewhere safe, not only on the phone they replace.
- The page shows how many are left and warns at 3 or fewer.
- **Make new recovery codes** gives you 10 new ones; the old ones stop working. Do this also if you closed the page before saving them.

## Trusted browsers

Tick **Trust this browser for 30 days** at the second step and this browser will not ask for it again for 30 days. It still asks for the password. Use it only on your own computer.

**Trusted browsers** lists them; **Remove** or **Remove all** ends the trust. It also ends when you change your password, log out everywhere, or when your role or your second step is reset. A plain **Log out** keeps it.

## When the station requires it

An admin can require two-step login from everyone. If you have no app or passkey yet, the next sign-in asks you to set one up before it lets you in. A session that is already running is not interrupted.

While it is required, you cannot remove your last working way to confirm a login. Add another one first.

## I lost my phone or passkey

1. Sign in with your password and choose **Use a recovery code instead**.
2. On **Account security**, remove what you lost and set up a new one.

With no recovery codes left, ask an admin to use **Reset two-step login** on your account (see [Users, permissions and the audit log](users-and-permissions.md#resetting-two-step-login)). You then sign in with your password alone and set it up again.

After 10 wrong codes in 15 minutes, codes are refused until the 15 minutes are over. A passkey still works.

## Related pages

- [Users, permissions and the audit log](users-and-permissions.md)
- [Getting started](getting-started.md)
- [Troubleshooting and FAQ](troubleshooting.md)
