require("dotenv").config();

const express = require("express");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const app = express();
const PORT = Number(process.env.PORT || 3000);

const DATA_DIR = path.join(__dirname, "data");
const BACKUP_DIR = path.join(__dirname, "backups");
const DB_FILE = path.join(DATA_DIR, "participantes.json");
const LOG_DIR = path.join(__dirname, "logs");
const LOG_FILE = path.join(LOG_DIR, "app.log");

const NON_WINNING_NUMBERS = new Set([
  5, 15, 25, 35, 45,
  55, 65, 75, 85, 95
]);

for (const dir of [DATA_DIR, BACKUP_DIR, LOG_DIR]) {
  fs.mkdirSync(dir, { recursive: true });
}

// REGISTO DE LOGS
function log(level, message, extra = {}) {
  const line = JSON.stringify({
    time: new Date().toISOString(),
    level,
    message,
    ...extra
  }) + "\n";

  fs.appendFile(LOG_FILE, line, () => {});

  if (level === "error") {
    console.error(message, extra);
  }
}

// LEITURA DA BASE DE DADOS
function readDB() {
  try {
    const db = JSON.parse(fs.readFileSync(DB_FILE, "utf8"));

    if (!Array.isArray(db.participants)) {
      db.participants = [];
    }

    return db;

  } catch (e) {
    if (e.code === "ENOENT") {
      return { participants: [] };
    }

    throw e;
  }
}

// GRAVAÇÃO DA BASE DE DADOS
function writeDB(db) {
  const tmp = DB_FILE + ".tmp";

  fs.writeFileSync(
    tmp,
    JSON.stringify(db, null, 2),
    { mode: 0o600 }
  );

  fs.renameSync(tmp, DB_FILE);
}

// BACKUPS
function backup() {
  try {
    if (!fs.existsSync(DB_FILE)) return;

    const stamp = new Date()
      .toISOString()
      .replace(/[:.]/g, "-");

    const filename = `participantes-${stamp}.json`;

    fs.copyFileSync(
      DB_FILE,
      path.join(BACKUP_DIR, filename)
    );

    const files = fs.readdirSync(BACKUP_DIR)
      .filter(x => x.endsWith(".json"))
      .sort();

    for (const old of files.slice(0, Math.max(0, files.length - 30))) {
      fs.unlinkSync(path.join(BACKUP_DIR, old));
    }

    log("info", "Backup concluído", { file: filename });

  } catch (e) {
    log("error", "Falha no backup", { error: e.message });
  }
}

// CONFIGURAÇÕES DO EXPRESS
app.disable("x-powered-by");
app.set("trust proxy", 1);

app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("X-Frame-Options", "DENY");

  if (process.env.NODE_ENV === "production") {
    res.setHeader(
      "Strict-Transport-Security",
      "max-age=31536000; includeSubDomains"
    );
  }

  next();
});

app.use(express.json({ limit: "20kb" }));
app.use(express.static(path.join(__dirname, "public")));

// TESTE DO SERVIDOR
app.get("/api/health", (_req, res) => {
  res.json({
    ok: true,
    status: "operacional",
    timestamp: new Date().toISOString()
  });
});

// REGISTAR PARTICIPANTE
app.post("/api/participantes", (req, res) => {
  try {
    const nome = String(req.body.nome || "").trim();
    const telefone = String(req.body.telefone || "").trim();
    const provincia = String(req.body.provincia || "").trim();
    const sexo = String(req.body.sexo || "").trim();
    const objectivo = String(req.body.objectivo || "").trim();

    if (
      nome.length < 2 ||
      nome.length > 120 ||
      telefone.length < 9 ||
      telefone.length > 20 ||
      !provincia ||
      objectivo.length < 2 ||
      objectivo.length > 1000
    ) {
      return res.status(400).json({
        erro: "Verifique os campos obrigatórios."
      });
    }

    const db = readDB();

    const id = "TVS-" +
      crypto.randomBytes(5).toString("hex").toUpperCase();

    const participante = {
      id,
      nome,
      telefone,
      provincia,
      sexo,
      objectivo,

      estado: "INSCRICAO_RECEBIDA",

      numeroEscolhido: null,
      resultado: null,
      escolhidoEm: null,

      criadoEm: new Date().toISOString()
    };

    db.participants.push(participante);

    writeDB(db);

    log("info", "Nova inscrição recebida", {
      referencia: id
    });

    res.status(201).json({
      ok: true,
      id,
      estado: participante.estado,
      mensagem: "Inscrição recebida. Guarde a sua referência. A inscrição não confirma vitória nem pagamento de prémio."
    });

  } catch (e) {
    log("error", "Erro ao guardar inscrição", {
      error: e.message
    });

    res.status(500).json({
      erro: "Não foi possível guardar a inscrição. Tente novamente."
    });
  }
});

// ESCOLHER UM NÚMERO
app.post("/api/participantes/:id/escolha", (req, res) => {
  try {
    const id = String(req.params.id || "").toUpperCase();

    const numero = Number(req.body.numero);

    if (
      !Number.isInteger(numero) ||
      numero < 1 ||
      numero > 100
    ) {
      return res.status(400).json({
        erro: "Escolha um número inteiro entre 1 e 100."
      });
    }

    const db = readDB();

    const participante = db.participants.find(
      p => p.id === id
    );

    if (!participante) {
      return res.status(404).json({
        erro: "Referência de participação não encontrada."
      });
    }

    // IMPEDIR UMA SEGUNDA ESCOLHA
    if (participante.numeroEscolhido !== null &&
        participante.numeroEscolhido !== undefined) {

      return res.status(409).json({
        erro: "Esta participação já tem um número escolhido.",
        numeroEscolhido: participante.numeroEscolhido,
        resultado: participante.resultado
      });
    }

    const naoPremiado = NON_WINNING_NUMBERS.has(numero);

    participante.numeroEscolhido = numero;
    participante.escolhidoEm = new Date().toISOString();

    if (naoPremiado) {
      participante.resultado = "NAO_PREMIADO";
      participante.estado = "PARTICIPACAO_TERMINADA";
    } else {
      participante.resultado = "SELECIONADO_PARA_VALIDACAO";
      participante.estado = "AGUARDA_VALIDACAO_DO_PREMIO";
    }

    writeDB(db);

    log("info", "Número escolhido", {
      referencia: id,
      numero,
      resultado: participante.resultado
    });

    res.json({
      ok: true,
      referencia: id,
      numeroEscolhido: numero,
      resultado: participante.resultado,
      estado: participante.estado,

      mensagem: naoPremiado
        ? "Este número não corresponde a um número premiado nesta tabela."
        : "Este número pertence à categoria seleccionada para validação do prémio de 27.000 MT. Aguarde a confirmação oficial do organizador."
    });

  } catch (e) {
    log("error", "Erro ao registar escolha", {
      error: e.message
    });

    res.status(500).json({
      erro: "Não foi possível guardar a escolha."
    });
  }
});

// CONSULTAR PARTICIPAÇÃO
app.get("/api/participantes/:id", (req, res) => {
  try {
    const id = String(req.params.id).toUpperCase();

    const item = readDB().participants.find(
      p => p.id === id
    );

    if (!item) {
      return res.status(404).json({
        erro: "Referência não encontrada."
      });
    }

    res.json({
      id: item.id,
      estado: item.estado,
      criadoEm: item.criadoEm,
      numeroEscolhido: item.numeroEscolhido ?? null,
      resultado: item.resultado ?? null
    });

  } catch (e) {
    log("error", "Erro na consulta", {
      error: e.message
    });

    res.status(500).json({
      erro: "Erro ao consultar."
    });
  }
});

// TRATAMENTO DE ERROS
app.use((err, req, res, next) => {
  log("error", "Erro não tratado", {
    error: err.message,
    path: req.path
  });

  res.status(500).json({
    erro: "Ocorreu um erro interno."
  });
});

// BACKUP AUTOMÁTICO
setInterval(
  backup,
  24 * 60 * 60 * 1000
).unref();

backup();

// INICIAR SERVIDOR
app.listen(PORT, () => {
  log("info", `Servidor iniciado na porta ${PORT}`);
  console.log(`TV SUCESSO disponível em http://localhost:${PORT}`);
});