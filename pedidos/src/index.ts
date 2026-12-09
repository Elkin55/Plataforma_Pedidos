import express, {Request, Response} from "express";
import {randomUUID} from "node:crypto";
import {contarPrimos} from "./calculo";
import {Worker} from "node:worker_threads";
import path from "node:path"
import { llamarConReintentos, aHttp } from "./inventario-grpc";

const PORT= Number(process.env.PORT?? 3000);
const INVENTARIO_URL= process.env.INVENTARIO_URL ?? "http://localhost:3001";
const TIMEOUT_MS = Number(process.env.TIMEOUT_MS ?? 2000);
const REPORTE_N =Number(process.env.REPORTE_N?? 8_000_000)

interface Pedido {
    id: string;
    clave: string;
    sku: string;
    cantidad: number;
    creadoEn: string;
}

const pedidos: Pedido []=[];
const pedidoPorClave = new Map<string, Pedido>();
const enProceso = new Set<string>();
const app= express();
app.use(express.json());

app.get ("/health",(_req: Request, res: Response) =>{

    res.json({status:"ok",servicio: "pedidos"});
});

app.get("/pedidos",(_req: Request, res: Response) =>{

    res.json(pedidos);

});

app.post("/pedidos",async(req: Request, res: Response )=>{
const {sku, cantidad}= req.body??{};
if (typeof sku !== "string" || !Number.isInteger(cantidad) || cantidad <=0){
     res.status(400).json ({error: " tipos de datos incorrectos o cantidad negativa"});
     return;
}

const clave = req.get("Idempotency-Key")?.trim() || randomUUID();

const previo = pedidoPorClave.get(clave);
if (previo) {
    if (previo.sku === sku && previo.cantidad === cantidad) {
        console.log("[pedidos] clave " + clave + " repetida, devuelvo el mismo pedido");
        res.set("Idempotent-Replayed", "true").status(201).json(previo);
        return;
    }
    console.log("[pedidos] clave " + clave + " ya usada con otros datos -> 422");
    res.status(422).json({ error: "CLAVE_REUTILIZADA", motivo: "la clave " + clave + " ya se uso con otro sku o cantidad", pedido: previo });
    return;
}

if (enProceso.has(clave)) {
    console.log("[pedidos] clave " + clave + " todavia en proceso -> 409");
    res.status(409).json({ error: "EN_PROCESO", motivo: "ya hay un pedido con la clave " + clave + " procesandose" });
    return;
}

enProceso.add(clave);
const inicio = performance.now();

try {
  await llamarConReintentos("Reservar", { sku, cantidad, clave });
  const pedido: Pedido = { id: randomUUID(), clave, sku, cantidad, creadoEn: new Date().toISOString() };
  pedidos.push(pedido);
  pedidoPorClave.set(clave, pedido);
  console.log("[pedidos] pedido creado " + pedido.id + " clave " + clave);
  res.status(201).json(pedido);
} catch (error) {
  const duracionMs = Math.round(performance.now() - inicio);
  const { status, cuerpo } = aHttp(error);
  console.error("[pedidos] " + cuerpo.error + ": " + cuerpo.motivo);
  res.status(status).json({ ...cuerpo, clave, duracionMs });
} finally {
  enProceso.delete(clave);
}
});

app.get("/cuadre/:sku", async (req: Request<{sku: string}>, res: Response) => {
    const sku = req.params.sku;
    try {
        const r = await fetch(INVENTARIO_URL + "/stock/" + encodeURIComponent(sku), { signal: AbortSignal.timeout(5000) });
        if (!r.ok) {
            res.status(r.status).json(await r.json());
            return;
        }
        const { inicial, disponible } = await r.json() as { inicial: number; disponible: number };
        const enPedidos = pedidos.filter((p) => p.sku === sku).reduce((t, p) => t + p.cantidad, 0);
        res.json({ sku, stockInicial: inicial, stockActual: disponible, enPedidos, fantasma: inicial - disponible - enPedidos });
    } catch (error) {
        res.status(503).json({ error: "inventario no disponible", motivo: String(error) });
    }
});

    function leerN(req: Request):number{
        const n = Number(req.query.n ?? REPORTE_N);
        return Number.isInteger(n) && n>0 && n<=50_000_000 ? n : REPORTE_N;
    };

app.get("/reporte/bloqueante",(req: Request, res: Response )=>{
    const n= leerN(req);
    const inicio= performance.now();
    const primos= contarPrimos(n);
    const duracionMs=Math.round(performance.now()-inicio);
    res.json({modo:"bloqueando",n, primos, duracionMs});
});

function contarPrimosenWorker(n:number): Promise<number>{

    return new Promise (( resolve,reject)=>{
            const archivo = path.join (__dirname, "worker-reporte.js");
            const w= new Worker(archivo, {workerData:{n}});
        w.once("message",(primos: number) => resolve(primos) );
        w.once("error",reject);

        });

};

app.get("/reporte/worker", async (req: Request, res: Response )=>{
 const n= leerN(req);
    const inicio= performance.now();
    const primos= await contarPrimosenWorker(n);
    const duracionMs=Math.round(performance.now()-inicio);
    res.json({modo:"worker",n, primos, duracionMs});

});

app.listen(PORT,()=>{

console.log("servivio de pedidos escuchando en el puerto: "+PORT+ " inventario: "+INVENTARIO_URL+ " timeout: "+TIMEOUT_MS+"ms");

});