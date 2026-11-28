.PHONY: config test acl-check train

config:
	docker compose config

test:
	@echo "=== Checking detector-api Python syntax ==="
	python -m py_compile services/detector-api/main.py services/detector-api/database.py services/detector-api/models.py services/detector-api/schemas.py
	@echo "=== Checking watchman Python syntax ==="
	python -m py_compile services/watchman/detect.py services/watchman/watchman_runner.py
	@echo "=== Checking Node.js syntax (api, build, edge-proxy) ==="
	node --check apps/api/index.js
	node --check apps/build/script.js
	node --check apps/edge-proxy/index.js

acl-check:
	bash infra/redis/acl-check.sh

train:
	cd services/watchman && python detect.py train logs_labeled.csv
