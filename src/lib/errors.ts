export class HttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly publicMessage: string,
  ) {
    super(publicMessage);
  }
}

export const notFound = () => new HttpError(404, "No encontrado");
export const badRequest = (msg = "Solicitud inválida") => new HttpError(400, msg);
