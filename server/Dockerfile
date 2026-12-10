FROM python:3.12-slim

WORKDIR /app

RUN pip install --no-cache-dir requests pillow

COPY server/ /app/server/

ENV VITRINE_HOST=0.0.0.0 \
    VITRINE_PORT=8780 \
    VITRINE_MODE=unraid-server \
    ROMS_ROOT=/data/roms \
    DATA_ROOT=/data/RetroGameLib \
    PYTHONUNBUFFERED=1

VOLUME ["/data/roms", "/data/RetroGameLib"]
EXPOSE 8780

CMD ["python", "-m", "server.app", "8780"]
