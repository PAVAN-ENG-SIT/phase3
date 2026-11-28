FROM python:3.10-slim

WORKDIR /app
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt
COPY detect.py bridge.py ./
COPY models/ ./models/

RUN useradd --create-home appuser
USER appuser
CMD ["python", "bridge.py"]
