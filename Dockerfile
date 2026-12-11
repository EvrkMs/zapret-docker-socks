FROM debian:bookworm-slim AS build

RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential ca-certificates curl libcap-dev libluajit-5.1-dev libmnl-dev \
    libnetfilter-queue-dev pkg-config zlib1g-dev \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /work
RUN curl --fail --silent --show-error --location \
    https://codeload.github.com/bol-van/zapret/tar.gz/refs/tags/v72.9 -o zapret.tar.gz \
    && echo 'f6f48fde0a93024701e350bee43ae12f14c26b6afacc7eef54c18faa275b3064  zapret.tar.gz' | sha256sum -c - \
    && tar -xzf zapret.tar.gz \
    && make -C zapret-72.9/nfq nfqws

# Flowseal 2.0.0-rc ships winws2 built from this commit (v1.0.7, Lua API 6).
ARG ZAPRET2_COMMIT=038c97e5819df10f8e8c22a2f1fffe57f2f7379b
RUN curl --fail --silent --show-error --location \
    "https://codeload.github.com/bol-van/zapret2/tar.gz/${ZAPRET2_COMMIT}" -o zapret2.tar.gz \
    && echo 'f31711fa2dc94135bd295542c8024e5db8f6adf71d4c542f7289f3e04347e29d  zapret2.tar.gz' | sha256sum -c - \
    && tar -xzf zapret2.tar.gz \
    && pkg-config --exists luajit \
    && make -C "zapret2-${ZAPRET2_COMMIT}/nfq2" nfqws2 \
    && install "zapret2-${ZAPRET2_COMMIT}/nfq2/nfqws2" /work/nfqws2

RUN curl --fail --silent --show-error --location \
    https://github.com/Flowseal/zapret-discord-youtube/releases/download/1.10.4/zapret-discord-youtube-1.10.4.tar.gz -o flowseal.tar.gz \
    && echo 'd64ec43e562dbeb0b11f8c0325a2f6fd61a0321bfcc3c40a23f020c553f3fdb6  flowseal.tar.gz' | sha256sum -c - \
    && tar -xzf flowseal.tar.gz \
    && cd zapret-discord-youtube-1.10.4 \
    && mkdir -p /flowseal/bin /flowseal/lists \
    && cp 'general (EXP).bat' 'general (ALT13).bat' /flowseal/ \
    && cp bin/*.bin /flowseal/bin/ \
    && cp lists/list-google.txt /flowseal/lists/

RUN curl --fail --silent --show-error --location \
    https://github.com/Flowseal/zapret-discord-youtube/releases/download/2.0.0-rc/zapret-discord-youtube-2.0.0-rc.tar.gz -o flowseal2.tar.gz \
    && echo '1602eb828993e05c7095c8575ed91b205ae8262ca5fee34b97b2aafa6b05662b  flowseal2.tar.gz' | sha256sum -c - \
    && tar -xzf flowseal2.tar.gz \
    && cd zapret-discord-youtube-2.0.0-rc \
    && mkdir -p /flowseal2/bin /flowseal2/lists /flowseal2/lua \
    && cp 'general (ALT14).bat' /flowseal2/ \
    && cp bin/*.bin /flowseal2/bin/ \
    && cp lists/list-google.txt /flowseal2/lists/ \
    && cp lua/blobs.lua lua/zapret-lib.lua lua/zapret-antidpi.lua /flowseal2/lua/

RUN curl --fail --silent --show-error --location \
    https://codeload.github.com/3proxy/3proxy/tar.gz/refs/tags/1.0.5 -o 3proxy.tar.gz \
    && echo 'a3ffd3f977306f9d35b4e09eefa35134355e35c7b91650e154336aaa0173c913  3proxy.tar.gz' | sha256sum -c - \
    && tar -xzf 3proxy.tar.gz \
    && cp 3proxy-1.0.5/Makefile.Linux 3proxy-1.0.5/src/Makefile.var \
    && make -C 3proxy-1.0.5/src OPENSSL_CHECK=false PCRE_CHECK=false ../bin/3proxy \
    && install 3proxy-1.0.5/bin/3proxy /work/3proxy

FROM node:22-bookworm-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
    libluajit-5.1-2 libmnl0 libnetfilter-queue1 nftables zlib1g \
    && rm -rf /var/lib/apt/lists/*

COPY --from=build /work/zapret-72.9/nfq/nfqws /usr/local/sbin/nfqws
COPY --from=build /work/nfqws2 /usr/local/sbin/nfqws2
COPY --from=build /work/3proxy /usr/local/sbin/3proxy
COPY --from=build /flowseal/ /opt/flowseal/
COPY --from=build /flowseal2/ /opt/flowseal2/
WORKDIR /app
COPY strategy.mjs entrypoint.mjs remote-socks.mjs ./

# As root, nfqws --dry-run also checks network capabilities absent during build.
USER node
RUN node entrypoint.mjs validate exp \
    && node entrypoint.mjs validate alt13 \
    && node entrypoint.mjs validate alt14
USER root

EXPOSE 1080/tcp
ENTRYPOINT ["node", "/app/entrypoint.mjs"]
CMD ["serve"]
