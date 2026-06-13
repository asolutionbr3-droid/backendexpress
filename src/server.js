import express from "express"
import dotenv from "dotenv"
import authRoutes from "./routes/auth.js"
import userRoutes from "./routes/users.js"
import paymentRoutes from "./routes/payment.js"

dotenv.config()

const app = express()

app.use((req, res, next) => {
  const origin = req.headers.origin || "*"
  res.setHeader("Access-Control-Allow-Origin", origin)
  res.setHeader("Access-Control-Allow-Credentials", "true")
  res.setHeader("Access-Control-Allow-Methods", "GET,HEAD,PUT,PATCH,POST,DELETE,OPTIONS")
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization")
  if (req.method === "OPTIONS") return res.status(204).end()
  next()
})

// Webhook do Stripe precisa de raw body — registrar antes do express.json()
app.use("/payment/webhook", express.raw({ type: "application/json" }))

app.use(express.json({ limit: "5mb" }))
app.use(express.urlencoded({ extended: true, limit: "5mb" }))

app.use("/auth", authRoutes)
app.use("/user", userRoutes)
app.use("/payment", paymentRoutes)

app.get("/health", (_req, res) => {
  res.json({ ok: true, status: "running", timestamp: new Date().toISOString() })
})

app.get("/", (_req, res) => {
  res.json({ status: "TechLink API Online" })
})

const PORT = process.env.PORT || 3333
app.listen(PORT, () => console.log(`API rodando na porta ${PORT}`))

export default app
