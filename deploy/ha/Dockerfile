FROM postgres:17.12
COPY requirements.txt /tmp/patroni-requirements.txt
RUN apt-get update && apt-get install -y --no-install-recommends python3-venv \
    && python3 -m venv /opt/patroni \
    && /opt/patroni/bin/pip install --no-cache-dir -r /tmp/patroni-requirements.txt \
    && rm -rf /var/lib/apt/lists/*
ENV PATH=/opt/patroni/bin:$PATH
COPY patroni.yaml /etc/patroni.yaml
USER postgres
ENTRYPOINT ["patroni", "/etc/patroni.yaml"]
CMD []
