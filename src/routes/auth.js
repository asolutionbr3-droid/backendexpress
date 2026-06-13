import express from "express"
import bcrypt from "bcryptjs"
import jwt from "jsonwebtoken"
import crypto from "crypto"
import { v4 as uuid } from "uuid"
import { supabase } from "../supabase.js"

const router = express.Router()

// ── Helpers ───────────────────────────────────────────────────────────────────

async function sendBrevoEmail({ to, toName, subject, html }) {
  const res = await fetch("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: {
      "api-key": process.env.BREVO_API_KEY,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({
      sender: { name: "TechLink", email: process.env.EMAIL_FROM || "noreply@driverstech.com" },
      to: [{ email: to, name: toName || to }],
      subject,
      htmlContent: html,
    }),
  })
  if (!res.ok) return { error: await res.text() }
  return { ok: true }
}

function isBcryptHash(str) {
  return typeof str === "string" && /^\$2[ab]\$\d+\$/.test(str)
}

// Gera slug único com até 5 tentativas
async function generateUniqueSlug(baseName) {
  const base = baseName.toLowerCase().replace(/[^a-z0-9]/g, "") || "user"
  for (let i = 0; i < 5; i++) {
    const slug = base + Math.random().toString(36).slice(2, 6)
    const { data } = await supabase.from("links").select("id").eq("slug", slug).maybeSingle()
    if (!data) return slug
  }
  return Math.random().toString(36).substring(2, 10)
}

// Cria os 5 botões padrão de motorista para um usuário novo
async function createDefaultDriverButtons(userId, whatsapp) {
  const wa = whatsapp ? whatsapp.replace(/\D/g, "") : ""
  const buttons = [
    { icon: "🚗", title: "UBER",     url: "",                                     color: "#222222", position: 0 },
    { icon: "🚖", title: "99",       url: "",                                     color: "#F5A623", position: 1 },
    { icon: "💬", title: "WHATSAPP", url: wa ? `https://wa.me/55${wa}` : "",      color: "#25D366", position: 2 },
    { icon: "📞", title: "LIGAR",    url: wa ? `tel:+55${wa}` : "",               color: "#2196F3", position: 3 },
    { icon: "💰", title: "PIX",      url: "",                                     color: "#32BCAD", position: 4 },
  ]
  await supabase.from("botoes").insert(
    buttons.map((b) => ({
      id: uuid(),
      user_id: userId,
      title: b.title,
      url: b.url,
      servico: b.title,
      numero: "",
      icon: b.icon,
      color: b.color,
      position: b.position,
    }))
  )
}

// ── Cadastro simples ──────────────────────────────────────────────────────────
router.post("/register", async (req, res) => {
  try {
    const { email, password } = req.body
    if (!email || !password)
      return res.status(400).json({ error: "Email e senha são obrigatórios" })

    const { data: existing } = await supabase.from("users").select("id").eq("email", email)
    if (existing?.length) return res.status(400).json({ error: "Email já cadastrado" })

    const name   = email.split("@")[0]
    const hash   = await bcrypt.hash(password, 10)
    const userId = uuid()

    const { error: insertErr } = await supabase
      .from("users")
      .insert({ id: userId, name, email, password: hash, role: "user" })
    if (insertErr) throw insertErr

    await supabase.from("profiles").insert({
      id: uuid(), user_id: userId, nome: name, display_name: name,
      uber: false, app99: false, eletrico: false, cidade: "", whatsapp: "", pix: "", foto: "",
    })

    const slug = await generateUniqueSlug(name)
    await supabase.from("links").insert({ id: uuid(), user_id: userId, slug })

    await createDefaultDriverButtons(userId, null)

    const token = jwt.sign({ id: userId, role: "user" }, process.env.JWT_SECRET)
    res.json({ ok: true, token, user: { id: userId, name, email }, slug })
  } catch (err) {
    console.error("Erro no register:", err)
    res.status(500).json({ error: "Erro ao criar conta" })
  }
})

// ── Cadastro completo de motorista ────────────────────────────────────────────
router.post("/register-driver", async (req, res) => {
  try {
    const {
      email, password,
      nome, displayName,
      uber = false, app99 = false, eletrico = false,
      cidade = "", whatsapp = "", pix = "", foto = "",
    } = req.body

    if (!email || !password || !nome)
      return res.status(400).json({ error: "Email, senha e nome são obrigatórios" })

    const { data: existing } = await supabase.from("users").select("id").eq("email", email)
    if (existing?.length) return res.status(400).json({ error: "Email já cadastrado" })

    const hash   = await bcrypt.hash(password, 10)
    const userId = uuid()

    const { error: insertErr } = await supabase
      .from("users")
      .insert({ id: userId, name: nome, email, password: hash, role: "user" })
    if (insertErr) throw insertErr

    await supabase.from("profiles").insert({
      id: uuid(), user_id: userId,
      nome,
      display_name: displayName || nome,
      uber, app99, eletrico,
      cidade, whatsapp, pix, foto,
      plan: "free",
    })

    const slug = await generateUniqueSlug(nome)
    await supabase.from("links").insert({
      id: uuid(), user_id: userId, slug,
      is_premium: false, verified: false, qr_enabled: false,
    })

    await createDefaultDriverButtons(userId, whatsapp)

    const token = jwt.sign({ id: userId, role: "user" }, process.env.JWT_SECRET)
    res.json({
      ok: true, token, slug,
      user: { id: userId, name: nome, email },
    })
  } catch (err) {
    console.error("Erro no register-driver:", err)
    res.status(500).json({ error: "Erro ao criar conta de motorista" })
  }
})

// ── Login ─────────────────────────────────────────────────────────────────────
router.post("/login", async (req, res) => {
  try {
    const { email, password } = req.body
    if (!email || !password)
      return res.status(400).json({ error: "Email e senha são obrigatórios" })

    const { data: users } = await supabase.from("users").select("*").eq("email", email)
    if (!users?.length) return res.status(401).json({ error: "Usuário não encontrado" })

    const user = users[0]
    if (!isBcryptHash(user.password))
      return res.status(401).json({ error: "Sua senha precisa ser redefinida. Use 'Recuperar senha'." })

    const valid = await bcrypt.compare(password, user.password)
    if (!valid) return res.status(401).json({ error: "Senha inválida" })

    const { data: linkRow } = await supabase
      .from("links").select("slug").eq("user_id", user.id).single()

    const slug  = linkRow?.slug || null
    const token = jwt.sign({ id: user.id, role: user.role }, process.env.JWT_SECRET)
    res.json({ token, slug, user: { id: user.id, name: user.name, email: user.email } })
  } catch (err) {
    console.error("Erro no login:", err)
    res.status(500).json({ error: "Erro interno ao fazer login" })
  }
})

// ── Google OAuth ──────────────────────────────────────────────────────────────
router.post("/google", async (req, res) => {
  try {
    const { credential } = req.body
    if (!credential) return res.status(400).json({ error: "Token ausente" })

    const googleRes = await fetch("https://www.googleapis.com/oauth2/v3/userinfo", {
      headers: { Authorization: `Bearer ${credential}` },
    })
    if (!googleRes.ok) {
      const errText = await googleRes.text()
      console.error("[Google] Token inválido:", googleRes.status, errText)
      return res.status(401).json({ error: "Token Google inválido. Tente novamente." })
    }

    const { email, name, picture, sub: googleId } = await googleRes.json()
    const { data: existingUsers } = await supabase.from("users").select("*").eq("email", email)

    let userId, userName

    if (!existingUsers?.length) {
      userId   = uuid()
      userName = name || email.split("@")[0]
      const fakeHash = await bcrypt.hash(googleId + process.env.JWT_SECRET, 10)

      await supabase.from("users").insert({ id: userId, name: userName, email, password: fakeHash, role: "user" })
      await supabase.from("profiles").insert({
        id: uuid(), user_id: userId, nome: userName, display_name: userName,
        uber: false, app99: false, eletrico: false, cidade: "", whatsapp: "", pix: "",
        foto: picture || "", plan: "free",
      })

      const slug = await generateUniqueSlug(userName)
      await supabase.from("links").insert({ id: uuid(), user_id: userId, slug })
      await createDefaultDriverButtons(userId, null)
    } else {
      userId   = existingUsers[0].id
      userName = existingUsers[0].name
    }

    const { data: linkRow } = await supabase
      .from("links").select("slug").eq("user_id", userId).single()

    const slug  = linkRow?.slug || null
    const token = jwt.sign({ id: userId, role: "user" }, process.env.JWT_SECRET)
    res.json({ ok: true, token, slug, user: { id: userId, name: userName, email, foto: picture || "" } })
  } catch (err) {
    console.error("Erro no login Google:", err)
    res.status(500).json({ error: "Falha ao autenticar com Google" })
  }
})

// ── Esqueci minha senha ───────────────────────────────────────────────────────
router.post("/forgot-password", async (req, res) => {
  const { email } = req.body
  if (!email) return res.status(400).json({ error: "Email obrigatório" })

  try {
    const { data: users } = await supabase.from("users").select("id, name").eq("email", email)
    const OK = { ok: true, message: "Se o email existir, você receberá um link de recuperação." }
    if (!users?.length) return res.json(OK)

    const { id: userId, name } = users[0]
    const token    = crypto.randomBytes(32).toString("hex")
    const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString()

    await supabase.from("password_reset_tokens").delete().eq("user_id", userId)
    const { error: insertErr } = await supabase.from("password_reset_tokens").insert({
      user_id: userId, token, expires_at: expiresAt, used: false,
    })
    if (insertErr) throw insertErr

    const frontendUrl = process.env.FRONTEND_URL || "http://localhost:5173"
    const resetLink   = `${frontendUrl}/recuperar-senha?token=${token}`

    res.json(OK)

    sendBrevoEmail({
      to: email, toName: name || email,
      subject: "Recuperação de senha – TechLink",
      html: `
        <div style="font-family:Arial,sans-serif;max-width:520px;margin:0 auto;background:#f9fafb;border-radius:16px;overflow:hidden">
          <div style="background:linear-gradient(135deg,#4CAF50,#45a049);padding:32px 24px;text-align:center">
            <div style="font-size:40px">🔑</div>
            <h1 style="color:white;margin:12px 0 4px;font-size:22px">Recuperar Senha</h1>
          </div>
          <div style="padding:32px 24px">
            <p style="color:#374151;font-size:15px;margin:0 0 8px">Olá, <strong>${name || "usuário"}</strong>!</p>
            <p style="color:#6b7280;font-size:14px;margin:0 0 24px">
              Clique no botão abaixo para criar uma nova senha:
            </p>
            <a href="${resetLink}"
               style="display:block;background:linear-gradient(135deg,#4CAF50,#45a049);color:white;text-decoration:none;
                      padding:14px 24px;border-radius:12px;font-weight:bold;font-size:15px;text-align:center;margin-bottom:24px">
              Redefinir minha senha
            </a>
            <p style="color:#9ca3af;font-size:12px;margin:0">
              ⏱ Este link expira em <strong>1 hora</strong>.
            </p>
          </div>
        </div>
      `,
    })
      .then((r) => { if (r.error) console.error("Brevo error:", r.error) })
      .catch((err) => console.error("Brevo exception:", err))
  } catch (err) {
    console.error("Erro forgot-password:", err)
    res.status(500).json({ error: "Erro ao processar solicitação" })
  }
})

// ── Redefinir senha com token ─────────────────────────────────────────────────
router.post("/reset-password", async (req, res) => {
  const { token, password } = req.body
  if (!token || !password) return res.status(400).json({ error: "Token e senha são obrigatórios" })
  if (password.length < 6) return res.status(400).json({ error: "Senha deve ter pelo menos 6 caracteres" })

  try {
    const now = new Date().toISOString()
    const { data: tokens } = await supabase
      .from("password_reset_tokens")
      .select("*").eq("token", token).eq("used", false).gte("expires_at", now)

    if (!tokens?.length)
      return res.status(400).json({ error: "Token inválido ou expirado. Solicite um novo link." })

    const { user_id } = tokens[0]
    const hash = await bcrypt.hash(password, 10)

    await supabase.from("users").update({ password: hash }).eq("id", user_id)
    await supabase.from("password_reset_tokens").update({ used: true }).eq("token", token)

    res.json({ ok: true, message: "Senha redefinida com sucesso!" })
  } catch (err) {
    console.error("Erro reset-password:", err)
    res.status(500).json({ error: "Erro ao redefinir senha" })
  }
})

export default router
