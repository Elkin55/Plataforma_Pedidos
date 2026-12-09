import path from "node:path";
import * as grpc from "@grpc/grpc-js";
import * as protoLoader from "@grpc/proto-loader";

const GRPC_PORT = Number(process.env.GRPC_PORT ?? 50051);

const definicion = protoLoader.loadSync(path.join(__dirname, "../proto/inventario.proto"), {
  keepCase: true,
  defaults: true,
});
const paquete = grpc.loadPackageDefinition(definicion) as any;

interface SolicitudStock {
  sku: string;
}

interface Stock {
  sku: string;
  disponible: number;
}

interface SolicitudReserva {
  sku: string;
  cantidad: number;
  clave: string
}

interface Reserva {
  sku: string;
  reservado: number;
  restante: number;
}

const esperar = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export const caos = { lentas: 0 };
const reservasHechas = new Map<string, Reserva> ();

export function iniciarGrpc(stock: Map<string, number>, retardoMs: number) {
  async function consultarStock(
    call: grpc.ServerUnaryCall<SolicitudStock, Stock>,
    callback: grpc.sendUnaryData<Stock>,
  ) {
    if (retardoMs > 0) await esperar(retardoMs);
    const sku = call.request.sku;
    const disponible = stock.get(sku);
    if (disponible === undefined) {
      callback({ code: grpc.status.NOT_FOUND, details: "sku no encontrado " + sku });
      return;
    }
    callback(null, { sku, disponible });
  }

  async function reservar(
    call: grpc.ServerUnaryCall<SolicitudReserva, Reserva>,
    callback: grpc.sendUnaryData<Reserva>,
  ) {
     // if (retardoMs > 0) await esperar(retardoMs);

        let demora = retardoMs;

        if (caos.lentas > 0) {
            caos.lentas--;
            demora = 3000;
            console.log("Esta reserva tardara 3 seg");
        }

        if (demora > 0) await esperar(demora)

    // const { sku, cantidad } = call.request;

    const {sku, cantidad, clave} = call.request;
    const previa = reservasHechas.get(clave);
    if (previa){
      if (previa.sku !== sku || previa.reservado !== cantidad) {
        console.log("clave " + clave + " ya usada con " + previa.reservado + " de " + previa.sku + "; llego " + cantidad + " de " + sku + " -> ALREADY_EXISTS");
        callback({ code: grpc.status.ALREADY_EXISTS, details: "la clave " + clave + " ya se uso con otros datos" });
        return;
      }
      console.log("reserva previa encontrado para la clave: " + clave)
      callback(null, previa);
      return
    }

    if (!Number.isInteger(cantidad) || cantidad <= 0) {
      callback({ code: grpc.status.INVALID_ARGUMENT, details: "la cantidad debe ser un entero mayor que 0" });
      return;
    }
    const disponible = stock.get(sku);
    if (disponible === undefined) {
      callback({ code: grpc.status.NOT_FOUND, details: "sku no encontrado " + sku });
      return;
    }
    if (disponible < cantidad) {
      callback({ code: grpc.status.FAILED_PRECONDITION, details: "stock insuficiente, disponible: " + disponible });
      return;
    }
    stock.set(sku, disponible - cantidad);
    const reserva = {sku, reservado: cantidad, restante: disponible-cantidad}
    if (clave) reservasHechas.set(clave, reserva);

      console.log("reservadas " + cantidad + " de " + sku + "; quedan " + reserva.restante + " clave " + clave);
    callback(null, { sku, reservado: cantidad, restante: disponible - cantidad });
  }

  const servidor = new grpc.Server();
  servidor.addService(paquete.inventario.Inventario.service, {
    ConsultarStock: consultarStock,
    Reservar: reservar,
  });
  servidor.bindAsync(`0.0.0.0:${GRPC_PORT}`, grpc.ServerCredentials.createInsecure(), (err) => {
    if (err) throw err;
    console.log("gRPC de inventario escuchando en el puerto: " + GRPC_PORT);
  });
}