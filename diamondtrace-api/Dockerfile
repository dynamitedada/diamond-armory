FROM python:3.12-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg fonts-dejavu-core libgomp1 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1 MKL_NUM_THREADS=1 OPENCV_FFMPEG_THREADS=1 PYTHONUNBUFFERED=1
RUN pip install --no-cache-dir flask gunicorn redis numpy==2.5.5 opencv-python-headless==5.1.0.95 scikit-learn==1.10.0 joblib==1.6.0 pillow
COPY . .
RUN useradd -m tracker
USER tracker
CMD ["sh","-c","gunicorn --workers 1 --threads 5 --timeout 600 -b 0.0.0.0:$PORT api:app"]

