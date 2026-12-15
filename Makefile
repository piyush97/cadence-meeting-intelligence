.PHONY: dev-backend dev-frontend test eval lint build-frontend tauri-check tauri-dev docker-up docker-down

dev-backend:
	cd backend && uv run uvicorn app.main:app --reload --host 0.0.0.0 --port 8000

dev-frontend:
	cd frontend && npm run dev

test:
	cd backend && uv run pytest -v

eval:
	cd backend && uv run python evals/run_eval.py

lint:
	cd backend && uv run ruff check app tests evals

build-frontend:
	cd frontend && npm run build

tauri-check:
	cd frontend/src-tauri && cargo check

tauri-dev:
	cd frontend && npm run tauri:dev

docker-up:
	docker compose up --build

docker-down:
	docker compose down
