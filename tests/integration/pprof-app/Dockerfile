FROM golang:1.25-alpine AS build
WORKDIR /src
COPY go.mod main.go ./
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /pprof-app .

FROM scratch
COPY --from=build /pprof-app /pprof-app
EXPOSE 6060
ENTRYPOINT ["/pprof-app"]
