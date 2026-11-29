"""
Agente: Reputación (prioridad baja)

Analiza reseñas de Google Maps del local y clasifica el tono.
Requiere IA para clasificación de sentimiento y redacción de respuestas.

Entradas:
- ID público del local en Google (place_id)
- API key de Google Places (del cliente o del estudio)

Salida: reseñas nuevas detectadas, clasificación de tono y borradores de respuesta.
"""

from base import BaseAgent, main


class ReputacionAgent(BaseAgent):
    AGENT_NAME = "reputacion"
    VERSION = "1.0"

    def run(self):
        # Este agente requiere IA externa para funcionar.
        # En la versión local sin IA, solo informa que está disponible
        # cuando se configure la integración con el estudio.

        # La clave de API se guarda en el almacén de credenciales del SO (keyring),
        # no en la base de datos. Aquí solo verificamos si hay configuración
        # guardada localmente (para demostración).

        return self.build_output(
            resumen="Agente de reputación: funcionalidad completa requiere suscripción Premium con IA del estudio",
            hallazgos=[{
                "tipo": "info",
                "detalle": "Este agente se ejecuta en el estudio con IA y revisión humana. En la versión local solo muestra este aviso. La clave de Google Places se guarda de forma segura en el almacén de credenciales del sistema.",
                "fuente": "plan_premium"
            }],
            estado="ok"
        )


if __name__ == "__main__":
    main(ReputacionAgent)