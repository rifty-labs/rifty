# The live tools of the records in ../fixtures (live-readings.ts, `TARGET`): the versions the project names
# (bash 5.3, git 2.53, Node 24.16.0, npm 11.21.3), and ubuntu-24.04's, as CI's runner has them, for the rest
# (coreutils 9.4, findutils 4.9.0, dash 0.5.12). Used by record.sh; CI does not build it.
FROM ubuntu:24.04@sha256:541f4bc68ba6724c7bbf055e3f8e9fd1be134f690a5521a22e7904249ed82f09 AS build
RUN apt-get update -qq && apt-get install -y -qq --no-install-recommends \
    bison build-essential ca-certificates curl xz-utils zlib1g-dev >/dev/null
WORKDIR /src
COPY SHA256SUMS .
RUN curl -fsSLO https://ftp.gnu.org/gnu/bash/bash-5.3.tar.gz \
 && curl -fsSLO "https://ftp.gnu.org/gnu/bash/bash-5.3-patches/bash53-00[1-9]" \
 && curl -fsSLO https://mirrors.edge.kernel.org/pub/software/scm/git/git-2.53.0.tar.xz \
 && curl -fsSLO https://nodejs.org/dist/v24.16.0/node-v24.16.0-linux-x64.tar.xz \
 && sha256sum -c --strict SHA256SUMS
RUN tar xzf bash-5.3.tar.gz && cd bash-5.3 && for patch in ../bash53-00*; do patch -s -p0 < "$patch"; done \
 && ./configure --prefix=/usr --without-bash-malloc >/dev/null && make -j4 >/dev/null 2>&1 \
 && make install DESTDIR=/out >/dev/null 2>&1
RUN tar xJf git-2.53.0.tar.xz && cd git-2.53.0 && export MAKEFLAGS= \
 && flags='prefix=/usr NO_CURL=1 NO_EXPAT=1 NO_GETTEXT=1 NO_OPENSSL=1 NO_PERL=1 NO_PYTHON=1 NO_RUST=1 NO_TCLTK=1' \
 && make -j4 $flags all >/dev/null 2>&1 && make $flags install DESTDIR=/out >/dev/null 2>&1
RUN mkdir -p /out/usr/local && tar xJf node-v24.16.0-linux-x64.tar.xz -C /out/usr/local --strip-components=1 \
 && PATH="/out/usr/local/bin:$PATH" npm install -g --prefix /out/usr/local npm@11.21.3 >/dev/null 2>&1

FROM ubuntu:24.04@sha256:541f4bc68ba6724c7bbf055e3f8e9fd1be134f690a5521a22e7904249ed82f09
COPY --from=build /out/ /
RUN install -d -m 1777 /work
