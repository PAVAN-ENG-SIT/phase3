FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

WORKDIR /app

RUN addgroup --system --gid 1000 appuser \
    && adduser --system --uid 1000 --ingroup appuser appuser

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY --chown=appuser:appuser . .

RUN mkdir -p /app/logs /app/out \
    && python detect.py train logs_labeled.csv \
    && chown -R appuser:appuser /app /app/logs /app/out

USER appuser

CMD ["python", "watchman_runner.py", "--log", "/app/logs/access_log.jsonl", "--model", "/app/model.joblib", "--out", "/app/out/alerts.jsonl"]
