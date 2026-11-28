.PHONY: config test acl-check train

config:
	docker compose config

test:
	cd apps/api && npm test
	cd apps/edge-proxy && npm test
	cd services/detector-api && pytest tests
	cd services/watchman && pytest tests

acl-check:
	bash infra/redis/acl-check.sh

train:
	cd services/watchman && python detect.py train logs_labeled.csv
