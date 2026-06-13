import express from "express"
import { v4 as uuid } from "uuid"
import { supabase } from "../supabase.js"

const router = express.Router()

// Botões padrão para motorista
const DEFAULT_DRIVER_BUTTONS = [
  { icon: "🚗", title: "UBER",     url: "", color: "#222222", position: 0 },
  { icon: "🚖", title: "99",       url: "", color: "#F5A623", position: 1 },
  { icon: "💬", title: "WHATSAPP", url: "", color: "#25D366", position: 2 },
  { icon: "📞", title: "LIGAR",    url: "", color: "#2196F3", position: 3 },
  { icon: "💰", title: "PIX",      url: "", color: "#32BCAD", position: 4 },
]

// ── Perfil ────────────────────────────────────────────────────────────────────

router.post("/profile", async (req, res) => {
  try {
    const { user_id, nome, displayName, uber, app99, eletrico, cidade, whatsapp, pix, foto } = req.body

    const { data: existing } = await supabase.from("profiles").select("id").eq("user_id", user_id)

    const payload = { nome, display_name: displayName, uber, app99, eletrico, cidade, whatsapp, pix, foto }

    if (existing?.length) {
      await supabase
        .from("profiles")
        .update({ ...payload, updated_at: new Date().toISOString() })
        .eq("user_id", user_id)
    } else {
      await supabase.from("profiles").insert({ id: uuid(), user_id, ...payload })
    }

    // Atualiza link_publico se existir
    try {
      const { data: linkRow } = await supabase.from("links").select("slug").eq("user_id", user_id).single()
      const slug = linkRow?.slug
      if (slug && process.env.FRONTEND_URL) {
        await supabase
          .from("profiles")
          .update({ link_publico: `${process.env.FRONTEND_URL}/view/${slug}` })
          .eq("user_id", user_id)
      }
    } catch (_) {}

    // Se o usuário tem whatsapp, atualiza os botões de WhatsApp/Ligar automaticamente
    if (whatsapp) {
      const wa = whatsapp.replace(/\D/g, "")
      const { data: botoes } = await supabase.from("botoes").select("id, title").eq("user_id", user_id)
      if (botoes?.length) {
        const waBtn = botoes.find((s) => s.title?.toUpperCase() === "WHATSAPP")
        const telBtn = botoes.find((s) => s.title?.toUpperCase() === "LIGAR")
        if (waBtn) await supabase.from("botoes").update({ url: `https://wa.me/55${wa}` }).eq("id", waBtn.id)
        if (telBtn) await supabase.from("botoes").update({ url: `tel:+55${wa}` }).eq("id", telBtn.id)
      }
    }

    res.json({ success: true, message: "Perfil salvo com sucesso!" })
  } catch (error) {
    console.error("Erro ao salvar perfil:", error)
    res.status(500).json({ success: false, message: "Erro ao salvar perfil" })
  }
})

router.get("/profile/:user_id", async (req, res) => {
  try {
    const { user_id } = req.params
    const [{ data }, { data: linkData }] = await Promise.all([
      supabase.from("profiles").select("*").eq("user_id", user_id).single(),
      supabase.from("links").select("slug, is_premium, qr_enabled, theme").eq("user_id", user_id).single(),
    ])

    if (!data) return res.json({ success: false, message: "Perfil não encontrado" })
    res.json({
      success: true,
      profile: {
        ...data,
        slug:       linkData?.slug || null,
        is_premium: linkData?.is_premium || false,
        qr_enabled: linkData?.qr_enabled || false,
        theme:      linkData?.theme || data.theme || "dark-night",
      },
    })
  } catch (error) {
    console.error("Erro ao buscar perfil:", error)
    res.status(500).json({ success: false, message: "Erro ao buscar perfil" })
  }
})

// ── Slug ──────────────────────────────────────────────────────────────────────

router.get("/slug/:user_id", async (req, res) => {
  try {
    const { data } = await supabase
      .from("links").select("slug").eq("user_id", req.params.user_id).single()
    res.json({ slug: data?.slug || null })
  } catch {
    res.status(500).json({ slug: null })
  }
})

router.put("/update-slug", async (req, res) => {
  try {
    const { user_id, slug } = req.body

    if (!slug || !/^[a-z0-9_-]{3,30}$/.test(slug)) {
      return res.status(400).json({
        success: false,
        message: "Slug inválido. Use apenas letras minúsculas, números, hífen ou underline (3–30 caracteres).",
      })
    }

    const { data: conflict } = await supabase.from("links").select("user_id").eq("slug", slug)
    if (conflict?.length && conflict[0].user_id !== user_id) {
      return res.status(409).json({ success: false, message: "Este slug já está em uso." })
    }

    const { data: existing } = await supabase.from("links").select("id").eq("user_id", user_id).single()
    if (existing) {
      await supabase.from("links").update({ slug }).eq("user_id", user_id)
    } else {
      await supabase.from("links").insert({ id: uuid(), user_id, slug })
    }

    res.json({ success: true, slug })
  } catch (error) {
    console.error("Erro ao atualizar slug:", error)
    res.status(500).json({ success: false, message: "Erro ao atualizar slug" })
  }
})

router.post("/generate-link", async (req, res) => {
  try {
    const { user_id } = req.body

    const { data: existing } = await supabase
      .from("links").select("slug").eq("user_id", user_id).single()

    let slug = existing?.slug

    if (!slug) {
      // Busca nome do perfil para o slug
      const { data: profile } = await supabase
        .from("profiles").select("nome").eq("user_id", user_id).single()
      const base = (profile?.nome || "user").toLowerCase().replace(/[^a-z0-9]/g, "")

      // Garante unicidade
      for (let i = 0; i < 5; i++) {
        const candidate = base + Math.random().toString(36).slice(2, 6)
        const { data: taken } = await supabase.from("links").select("id").eq("slug", candidate).maybeSingle()
        if (!taken) { slug = candidate; break }
      }
      if (!slug) slug = Math.random().toString(36).substring(2, 10)

      await supabase.from("links").insert({ id: uuid(), user_id, slug })

      // Auto-cria perfil mínimo se não existir
      const { data: existingProfile } = await supabase
        .from("profiles").select("id").eq("user_id", user_id).single()
      if (!existingProfile) {
        await supabase.from("profiles").insert({ id: uuid(), user_id, nome: "Usuário" })
      }
    }

    const frontendUrl = process.env.FRONTEND_URL || ""
    res.json({ success: true, link: `${frontendUrl}/view/${slug}`, slug })
  } catch (error) {
    console.error("Erro ao gerar link:", error)
    res.status(500).json({ success: false, message: "Erro ao gerar link" })
  }
})

// ── Botões / Serviços ─────────────────────────────────────────────────────────

// Criar botão dinâmico
router.post("/botoes", async (req, res) => {
  try {
    const { user_id, title, url, numero, icon, color, order } = req.body

    const { data: count } = await supabase
      .from("botoes").select("id", { count: "exact" }).eq("user_id", user_id)

    const { data: profile } = await supabase.from("profiles").select("plan").eq("user_id", user_id).single()
    const limit = profile?.plan === "premium" ? 15 : 5
    if ((count?.length || 0) >= limit) {
      return res.status(403).json({
        success: false,
        message: `Limite de ${limit} botões atingido para o plano ${profile?.plan || "free"}.`,
      })
    }

    const servico = url ? `${title} | ${url}` : title
    const { data: newService, error } = await supabase
      .from("botoes")
      .insert({
        id: uuid(), user_id, title, url: url || "",
        servico, numero: numero || "", icon: icon || "🔗",
        color: color || "#4CAF50", position: order ?? 0,
      })
      .select().single()

    if (error) throw error
    res.json({ success: true, message: "Botão adicionado", service: newService })
  } catch (error) {
    console.error("Erro ao adicionar botão:", error)
    res.status(500).json({ success: false, message: "Erro ao adicionar botão" })
  }
})

// Listar botões
router.get("/botoes/:user_id", async (req, res) => {
  try {
    const { data } = await supabase
      .from("botoes").select("*").eq("user_id", req.params.user_id)
      .order("position", { ascending: true })
    res.json({ success: true, services: data || [] })
  } catch (error) {
    console.error("Erro ao buscar botões:", error)
    res.status(500).json({ success: false, message: "Erro ao buscar botões" })
  }
})

// Reordenar botões — body: { botoes: [{ id, position }] }
// IMPORTANTE: deve ficar antes de PUT /botoes/:id para não colidir
router.put("/botoes/reorder", async (req, res) => {
  try {
    const { botoes: lista } = req.body
    if (!Array.isArray(lista) || !lista.length) {
      return res.status(400).json({ success: false, message: "Lista de botões inválida" })
    }
    await Promise.all(
      lista.map(({ id, position }) =>
        supabase.from("botoes").update({ position }).eq("id", id)
      )
    )
    res.json({ success: true, message: "Ordem atualizada" })
  } catch (error) {
    console.error("Erro ao reordenar botões:", error)
    res.status(500).json({ success: false, message: "Erro ao reordenar botões" })
  }
})

// Atualizar botão
router.put("/botoes/:id", async (req, res) => {
  try {
    const { title, url, numero, icon, color, order } = req.body
    const servico = url ? `${title} | ${url}` : title

    await supabase
      .from("botoes")
      .update({ title, url: url || "", servico, numero: numero || "", icon, color, position: order ?? 0 })
      .eq("id", req.params.id)

    res.json({ success: true, message: "Botão atualizado" })
  } catch (error) {
    console.error("Erro ao atualizar botão:", error)
    res.status(500).json({ success: false, message: "Erro ao atualizar botão" })
  }
})

// Deletar botão
router.delete("/botoes/:id", async (req, res) => {
  try {
    await supabase.from("botoes").delete().eq("id", req.params.id)
    res.json({ success: true, message: "Botão excluído" })
  } catch (error) {
    console.error("Erro ao excluir botão:", error)
    res.status(500).json({ success: false, message: "Erro ao excluir botão" })
  }
})

// Criar botões padrão (se o usuário ainda não tem nenhum)
router.post("/setup-defaults", async (req, res) => {
  try {
    const { user_id } = req.body
    if (!user_id) return res.status(400).json({ success: false, message: "user_id obrigatório" })

    const { data: existing } = await supabase.from("botoes").select("id").eq("user_id", user_id)
    if (existing?.length) {
      return res.json({ success: true, message: "Botões já existem", created: false })
    }

    // Pega whatsapp do perfil para pré-preencher os botões
    const { data: profile } = await supabase
      .from("profiles").select("whatsapp").eq("user_id", user_id).single()
    const wa = (profile?.whatsapp || "").replace(/\D/g, "")

    const buttons = DEFAULT_DRIVER_BUTTONS.map((b) => {
      let url = b.url
      if (wa && b.title === "WHATSAPP") url = `https://wa.me/55${wa}`
      if (wa && b.title === "LIGAR")    url = `tel:+55${wa}`
      return { id: uuid(), user_id, title: b.title, url, servico: b.title, numero: "", icon: b.icon, color: b.color, position: b.position }
    })

    await supabase.from("botoes").insert(buttons)
    res.json({ success: true, message: "Botões padrão criados", created: true })
  } catch (error) {
    console.error("Erro ao criar botões padrão:", error)
    res.status(500).json({ success: false, message: "Erro ao criar botões padrão" })
  }
})

// ── Página pública ────────────────────────────────────────────────────────────
router.get("/public/:slug", async (req, res) => {
  try {
    const { slug } = req.params

    const { data: linkData } = await supabase
      .from("links").select("*").eq("slug", slug).single()

    if (!linkData) return res.json({ success: false, message: "Link não encontrado" })

    const [{ data: profile }, { data: services }] = await Promise.all([
      supabase.from("profiles").select("*").eq("user_id", linkData.user_id).single(),
      supabase.from("botoes").select("*").eq("user_id", linkData.user_id)
        .order("position", { ascending: true }).limit(15),
    ])

    if (!profile) return res.json({ success: false, message: "Perfil não encontrado" })

    const plan   = profile.plan || "free"
    const theme  = linkData.theme || profile.theme || "dark-night"
    const isPremium = plan === "premium"

    res.json({
      success: true,
      plan,
      theme,
      is_premium:     linkData.is_premium  || false,
      qr_enabled:     linkData.qr_enabled  || false,
      verified:       linkData.verified    || false,
      custom_color:   linkData.custom_color  || null,
      floating_icons: linkData.floating_icons || null,
      // profile inclui user_id para isOwnPage funcionar no frontend
      profile: { ...profile, plan, theme },
      services: (services || []).slice(0, isPremium ? 15 : 5),
    })
  } catch (error) {
    console.error("Erro ao buscar perfil público:", error)
    res.status(500).json({ success: false, message: "Erro ao buscar perfil" })
  }
})

// ── Configurações do link ─────────────────────────────────────────────────────
router.put("/link-settings", async (req, res) => {
  try {
    const { user_id, theme, qr_enabled, custom_color, floating_icons } = req.body

    const update = { updated_at: new Date().toISOString() }
    if (theme          !== undefined) update.theme          = theme
    if (qr_enabled     !== undefined) update.qr_enabled     = qr_enabled
    if (custom_color   !== undefined) update.custom_color   = custom_color
    if (floating_icons !== undefined) update.floating_icons = floating_icons

    await supabase.from("links").update(update).eq("user_id", user_id)
    res.json({ success: true, message: "Configurações atualizadas" })
  } catch (error) {
    console.error("Erro ao atualizar link-settings:", error)
    res.status(500).json({ success: false, message: "Erro ao atualizar configurações" })
  }
})

// ── Premium ───────────────────────────────────────────────────────────────────
router.post("/activate-premium", async (req, res) => {
  try {
    const { user_id } = req.body

    await supabase.from("profiles").update({ plan: "premium" }).eq("user_id", user_id)
    await supabase
      .from("links")
      .update({ is_premium: true, verified: true, qr_enabled: true, updated_at: new Date().toISOString() })
      .eq("user_id", user_id)

    res.json({ success: true, message: "Premium ativado com QR Code habilitado" })
  } catch (error) {
    console.error("Erro ao ativar premium:", error)
    res.status(500).json({ success: false, message: "Erro ao ativar premium" })
  }
})

export default router
