FROM python:3.10-slim

WORKDIR /app
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt
COPY detect.py bridge.py ./
RUN mkdir -p /app/models && useradd --create-home appuser && chown -R appuser:appuser /app
USER appuser
CMD ["python", "bridge.py"]
