FROM node:22-bookworm-slim
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl git python3 \
  && rm -rf /var/lib/apt/lists/* \
  && usermod --login agent --home /home/agent --move-home node \
  && groupmod --new-name agent node \
  && mkdir -p /home/agent/workspace \
  && chown -R agent:agent /home/agent \
  && find / -xdev -type f -perm /6000 -exec chmod a-s {} +
COPY egress-proxy.mjs /opt/harbor/egress-proxy.mjs
ENV HOME=/home/agent
USER 1000:1000
WORKDIR /home/agent/workspace
CMD ["sleep", "infinity"]
