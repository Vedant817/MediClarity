# MediClarity Docling OCR microservice (T3.10, ADR-0036).
# Pin the base image by digest before any production build, e.g.:
#   FROM python:3.12-slim@sha256:<digest-from-registry>
FROM python:3.12-slim

ENV PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1

WORKDIR /app

COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

COPY app.py ./

# Non-root runtime user; no secrets are baked into the image.
RUN groupadd --system appuser && useradd --system --gid appuser appuser
USER appuser

EXPOSE 8001

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8001/health', timeout=3)"

# --no-access-log: request paths/bodies must never reach logs (zero PHI logging).
CMD ["uvicorn", "app:app", "--host", "0.0.0.0", "--port", "8001", "--no-access-log"]
