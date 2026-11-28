FROM python:3.12-slim
WORKDIR /app
ENV HOST=0.0.0.0 PORT=8080 PYTHONUNBUFFERED=1
COPY server.py enao.py favorites.py ./
COPY static ./static
COPY data ./data
COPY cache/genres ./cache/genres
EXPOSE 8080
CMD ["python3", "server.py"]
